import { NextRequest, NextResponse } from 'next/server';
import { execFile } from 'child_process';
import { promisify } from 'util';
import path from 'path';
import { connectToDatabase } from '@/lib/mongodb';
import { getAuthenticatedUser, isStaffOrAdminAuthenticated, isSuperAdminAuthenticated } from '@/lib/auth';
import Container from '@/models/Container';
import Shipment from '@/models/Shipment';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import LoadingPlanPrediction from '@/models/LoadingPlanPrediction';
import LoadingPlanModelState from '@/models/LoadingPlanModelState';
import { parseMetricNumber } from '@/lib/metricUtils';
import { computeContainerStatus } from '@/lib/containerStatus';
import { executeDualAiCompletion } from '@/lib/dualAiService';
import { getLatestTradeNewsForContext } from '@/lib/tradeNewsService';
import { getNotionApiKey, searchNotionResources } from '@/lib/notion';
import {
  buildEnrichedUnloadedStock,
  getOrInitModelState,
  matchAndLearnFromActualPlans,
  predictNewLoadingPlans,
  trainAndPersistTfModel,
  trainLoadingPlanModelInTs,
} from '@/lib/loadingPlanMlEngine';
import { evaluateItemCustomsRisk, resolveWarehouseGroup } from '@/lib/customsRulesEngine';

const execFileAsync = promisify(execFile);

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function sanitizeModelStateForClient(modelState: any) {
  if (!modelState) return null;
  const { nlpModel, rlPolicy, gnnModel, clusteringModel, anomalyDetection, tfModelWeights, featureWeights, ...rest } = modelState;
  return {
    ...rest,
    featureWeights: featureWeights
      ? {
          typeLoadRates: featureWeights.typeLoadRates || {},
          categoryLoadRates: featureWeights.categoryLoadRates || {},
          warehouseLoadRates: featureWeights.warehouseLoadRates || {},
        }
      : undefined,
    tfModelWeights: tfModelWeights
      ? { modelVersion: tfModelWeights.modelVersion || 'tfjs-loading-risk-v1.0', trainedAt: tfModelWeights.trainedAt }
      : null,
  };
}

function buildDeterministicCustomsReview(plan: any): string {
  const totals = plan.predictedTotals || {};
  const cr = plan.customsComplianceReport || {};
  return [
    `• Container Utilization: ${totals.totalCbm} / 67.7 CBM (${totals.cbmUtilizationPct}%), Payload ${totals.totalPayloadKg?.toLocaleString()} kg (Max 28,750 kg), Gross ${totals.totalGrossWeightKg?.toLocaleString()} kg (Max 32,500 kg).`,
    `• Warehouse Grouping: ${plan.warehouseGroup === 'YIWU_GROUP' ? 'Yiwu Cluster (AS-14 + YW-55 safely combined)' : 'Guangzhou Cluster (RS-21 isolated)'}.`,
    `• India/China Customs: India Risk=${cr.indiaRiskLevel || 'LOW'}, China Risk=${cr.chinaRiskLevel || 'LOW'}, Compliance Score=${totals.complianceScore || 90}/100.`,
    ...(Array.isArray(cr.recommendations) ? cr.recommendations.map((r: string) => `• ${r}`) : []),
    ...(Array.isArray(cr.warnings) ? cr.warnings.map((w: string) => `⚠ ${w}`) : []),
  ].join('\n');
}

async function generateAiCustomsReview(plan: any, timeoutMs = 4500): Promise<string> {
  const withTimeout = <T>(p: Promise<T>, ms: number, fallback: T): Promise<T> =>
    Promise.race([p, new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms))]);

  const [newsText, notionRes] = await Promise.all([
    withTimeout(getLatestTradeNewsForContext().catch(() => ''), 1500, ''),
    getNotionApiKey()
      ? withTimeout(searchNotionResources('customs loading').catch(() => ({ success: false, results: [] })), 1800, { success: false, results: [] })
      : Promise.resolve({ success: false, results: [] }),
  ]);
  const notionTitles = (notionRes as any)?.results?.slice(0, 4).map((r: any) => r?.properties?.title?.title?.[0]?.plain_text || r?.id).filter(Boolean).join(', ') || '';
  const totals = plan.predictedTotals || {};
  const anom = plan.anomalyReport || {};
  const stack = plan.stackingSummary || {};
  const items = Array.isArray(plan.items) ? plan.items : [];
  const itemLines = items
    .slice(0, 22)
    .map(
      (it: any, idx: number) =>
        `${idx + 1}. #${it.receipt} [${it.warehouse}] | ${it.date} (FIFO ${it.fifoAgeDays}d) | ${it.english} (${it.itemUse}, HSN ${it.hsnCode}) | Type=${it.cargoType.toUpperCase()} Risk=${it.riskLevel}(${it.riskScore}) NLP=${it.nlpPredictedRiskClass || 'LOW'} | Bay${it.spatialPlacement?.bay || 1}-${it.spatialPlacement?.layer || 'MID'} | Load ${it.plannedQty}/${it.availableQty} CTN${it.isPartialSplit ? ' [PARTIAL SPLIT]' : ''} | ${it.plannedCbm} CBM, ${it.plannedWeightKg} kg | Marka=${it.mainMarka || '-'}${it.anomalyDetected ? ` [ANOMALY ${it.anomalyScore}]` : ''}`
    )
    .join('\n');

  const systemPrompt = `You are a Senior China-to-India Sea Freight & Customs Loading Plan Agent powered by NVIDIA AI, Gemini AI, and Notion workspace context.
Review the 40ft container loading plan against:
1. India Customs rules (CBIC ICEGATE RMS, BIS QCO for Toys/Electronics/Footwear, IPR Brand/Copy rules, Lithium Battery IMDG/BIS, CDSCO cosmetics/liquids).
2. China Export rules (Yiwu 1039 Market Procurement for AS-14+YW-55 vs Guangzhou/Nansha RS-21 General Trade, DG battery UN38.3, container road weight limits).
3. 40ft container specs: ~67.7 CBM target, 3,750 kg tare, max 28,750 kg payload, max 32,500 kg gross weight.
4. FIFO order, risky-item partial splitting, 3D Bay/Layer axle balance, and flagged inventory anomalies.
Keep response concise, structured with bullet points (India Customs Check, China Export Check, 3D Stacking & Weight/CBM Check, Anomaly & Final Verdict).`;

  const userPrompt = `Plan: ${plan.suggestedPlanAlias} (${plan.warehouseGroup}, Warehouses: ${(plan.warehouses || []).join(', ')})
Totals: ${totals.totalCbm} CBM (${totals.cbmUtilizationPct}%), Payload ${totals.totalPayloadKg} kg, Gross ${totals.totalGrossWeightKg} kg, ${totals.totalCartons} CTN, ${totals.itemCount} items.
Risk Mix: ${totals.riskyCbmPct}% risky CBM (${totals.customCount} custom, ${totals.copyCount} copy, ${totals.batteryCount} battery). Avg FIFO age: ${totals.avgFifoAgeDays} days.
3D Stacking & GNN: Efficiency ${stack.stackingEfficiencyScore || 90}%, Axle Balance ${stack.axleBalanceScore || 90}%, GNN Cohesion ${stack.gnnSpatialCohesionScore || 80}%.
Anomalies Flagged: ${anom.flaggedCount || 0} (Critical: ${anom.criticalCount || 0}).
${notionTitles ? `Notion Workspace SOPs: ${notionTitles}\n` : ''}${newsText ? `\nRecent Trade News:\n${newsText}\n` : ''}
Items:
${itemLines}`;

  const ai = await withTimeout(
    executeDualAiCompletion({
      systemPrompt,
      userPrompt,
      temperature: 0.25,
      maxTokens: 650,
      actionContext: 'loading_plan_ml_review',
    }).catch(() => ({ text: '', provider: 'none' as const })),
    timeoutMs,
    { text: '', provider: 'none' as const }
  );

  if (ai.text) return ai.text;

  // Deterministic fallback summary if external LLM keys are rate-limited or timed out
  return buildDeterministicCustomsReview(plan);
}

export async function GET(req: NextRequest) {
  if (!isStaffOrAdminAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const { searchParams } = new URL(req.url);
    const trainedContainer = searchParams.get('trainedContainer')?.trim();
    const trainedHistory = searchParams.get('trainedHistory') === '1';

    // On-demand full manifest review/download for a specific historical trained loading plan
    if (trainedContainer) {
      const escaped = trainedContainer.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(`^${escaped}$`, 'i');
      const [containerDoc, shipments] = await Promise.all([
        Container.findOne({ $or: [{ container: regex }, { containerNumber: regex }] })
          .select('container containerNumber shippingLine warehouse loadingDate startDate planStatus shipmentCount totalQuantity totalVolume totalWeight isDelivered deliveryDate eta')
          .lean() as Promise<any>,
        Shipment.find({ container: regex })
          .select('receipt receiptId warehouse date loadingDate party mainMarka subMarka packaging commodity english chinese quantity originalTotalQuantity isSplit weight volume type remarks isLabblerGoods status')
          .sort({ date: 1, receipt: 1 })
          .lean() as Promise<any[]>,
      ]);

      let totalCbm = 0;
      let totalWeightKg = 0;
      let totalCartons = 0;
      let splitCount = 0;
      let riskyCount = 0;

      const items = shipments.map((s: any, idx: number) => {
        const qty = parseInt(String(s.quantity || '0'), 10) || 0;
        const origQty = Math.max(qty, parseInt(String(s.originalTotalQuantity || qty), 10) || qty);
        const cbm = parseMetricNumber(s.volume);
        const wt = parseMetricNumber(s.weight);
        totalCartons += qty;
        totalCbm += cbm;
        totalWeightKg += wt;
        const isSplit = Boolean(s.isSplit || qty < origQty);
        if (isSplit) splitCount++;

        const evalRes = evaluateItemCustomsRisk({
          commodity: s.commodity,
          english: s.english,
          chinese: s.chinese,
          remarks: s.remarks,
          type: s.type,
          isLabblerGoods: s.isLabblerGoods,
          mainMarka: s.mainMarka,
          warehouse: s.warehouse,
          remainingQuantity: qty,
          quantity: origQty,
        });
        if (evalRes.isRisky) riskyCount++;

        return {
          sNo: idx + 1,
          receipt: s.receipt,
          warehouse: s.warehouse || containerDoc?.warehouse || '',
          date: s.date || '',
          party: s.party || '',
          mainMarka: s.mainMarka || '',
          subMarka: s.subMarka || '',
          packaging: s.packaging || 'Carton',
          commodity: s.english || s.commodity || '',
          chinese: s.chinese || '',
          itemUse: evalRes.itemUse,
          hsnCode: evalRes.hsnCode,
          cargoType: evalRes.cargoType,
          riskLevel: evalRes.riskLevel,
          riskScore: evalRes.riskScore,
          indiaCustomsRule: evalRes.indiaCustomsRule,
          chinaCustomsRule: evalRes.chinaCustomsRule,
          quantity: qty,
          originalTotalQuantity: origQty,
          isSplit,
          cbm: Math.round(cbm * 1000) / 1000,
          weightKg: Math.round(wt * 100) / 100,
          remarks: s.remarks || '',
        };
      });

      const whGroup = resolveWarehouseGroup(containerDoc?.warehouse || items[0]?.warehouse || '');
      return NextResponse.json({
        success: true,
        trainedPlan: {
          container: containerDoc?.container || trainedContainer,
          containerNumber: containerDoc?.containerNumber || '',
          shippingLine: containerDoc?.shippingLine || '',
          warehouse: containerDoc?.warehouse || items[0]?.warehouse || '',
          warehouseGroup: whGroup.groupKey,
          groupLabel: whGroup.label,
          loadingDate: containerDoc?.loadingDate || containerDoc?.startDate || '',
          planStatus: containerDoc?.planStatus || (containerDoc?.isDelivered ? 'Delivered' : 'Loaded'),
          totalCartons,
          totalCbm: Math.round(totalCbm * 100) / 100,
          totalWeightKg: Math.round(totalWeightKg * 10) / 10,
          itemCount: items.length,
          splitCount,
          riskyCount,
          items,
        },
      });
    }

    // Paginated list of historical trained loading plans
    if (trainedHistory) {
      const page = Math.max(1, parseInt(searchParams.get('page') || '1', 10) || 1);
      const limit = Math.min(Math.max(1, parseInt(searchParams.get('limit') || '20', 10) || 20), 60);
      const search = searchParams.get('search')?.trim();
      const skip = (page - 1) * limit;

      const cQuery: Record<string, any> = { shipmentCount: { $gt: 0 } };
      if (search) {
        const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const regex = new RegExp(escaped, 'i');
        cQuery.$or = [{ container: regex }, { containerNumber: regex }, { warehouse: regex }, { shippingLine: regex }];
      }

      const [totalCount, docs] = await Promise.all([
        Container.countDocuments(cQuery),
        Container.find(cQuery)
          .select('container containerNumber shippingLine warehouse loadingDate startDate planStatus shipmentCount totalQuantity totalVolume totalWeight isDelivered')
          .sort({ loadingDate: -1, createdAt: -1 })
          .skip(skip)
          .limit(limit)
          .lean(),
      ]);

      return NextResponse.json({
        success: true,
        trainedContainers: (docs as any[]).map((c) => ({
          container: c.container,
          containerNumber: c.containerNumber || '',
          shippingLine: c.shippingLine || '',
          warehouse: c.warehouse || '',
          warehouseGroup: resolveWarehouseGroup(c.warehouse || '').groupKey,
          loadingDate: c.loadingDate || c.startDate || '',
          planStatus: c.planStatus || (c.isDelivered ? 'Delivered' : 'Planning'),
          shipmentCount: c.shipmentCount || 0,
          totalQuantity: c.totalQuantity || 0,
          totalVolume: c.totalVolume || '',
          totalWeight: c.totalWeight || '',
        })),
        pagination: {
          page,
          limit,
          totalCount,
          totalPages: Math.max(1, Math.ceil(totalCount / limit)),
          hasMore: skip + docs.length < totalCount,
        },
      });
    }

    // Dedicated Comprehensive Analytics & Charts Endpoint (?analytics=1)
    if (searchParams.get('analytics') === '1') {
      type RiskTierKey = 'veryRisky' | 'risky' | 'normal' | 'safe';
      const classifyFourRiskTier = (riskScore: number, cargoType: string, riskLevel: string): RiskTierKey => {
        const lvl = String(riskLevel || '').toUpperCase();
        const cType = String(cargoType || '').toLowerCase();
        if (lvl === 'CRITICAL' || cType === 'battery' || cType === 'copy' || riskScore >= 80) return 'veryRisky';
        if (lvl === 'HIGH' || cType === 'custom' || riskScore >= 55) return 'risky';
        if (lvl === 'MEDIUM' || riskScore >= 25) return 'normal';
        return 'safe';
      };

      const makeTierBucket = () => ({
        veryRisky: { cbm: 0, cartons: 0, weightKg: 0, items: 0 },
        risky: { cbm: 0, cartons: 0, weightKg: 0, items: 0 },
        normal: { cbm: 0, cartons: 0, weightKg: 0, items: 0 },
        safe: { cbm: 0, cartons: 0, weightKg: 0, items: 0 },
        totalCbm: 0,
        totalCartons: 0,
        totalWeightKg: 0,
        totalItems: 0,
      });

      const addTierMetrics = (bucket: ReturnType<typeof makeTierBucket>, tier: RiskTierKey, cbm: number, ctn: number, wt: number) => {
        bucket[tier].cbm += cbm;
        bucket[tier].cartons += ctn;
        bucket[tier].weightKg += wt;
        bucket[tier].items += 1;
        bucket.totalCbm += cbm;
        bucket.totalCartons += ctn;
        bucket.totalWeightKg += wt;
        bucket.totalItems += 1;
      };

      const formatTierPercentages = (bucket: ReturnType<typeof makeTierBucket>) => {
        const pct = (part: number, tot: number) => (tot > 0 ? Math.round((part / tot) * 1000) / 10 : 0);
        return {
          totalCbm: Math.round(bucket.totalCbm * 100) / 100,
          totalCartons: Math.round(bucket.totalCartons),
          totalWeightKg: Math.round(bucket.totalWeightKg),
          totalItems: bucket.totalItems,
          cbm: {
            veryRisky: Math.round(bucket.veryRisky.cbm * 100) / 100,
            risky: Math.round(bucket.risky.cbm * 100) / 100,
            normal: Math.round(bucket.normal.cbm * 100) / 100,
            safe: Math.round(bucket.safe.cbm * 100) / 100,
            veryRiskyPct: pct(bucket.veryRisky.cbm, bucket.totalCbm),
            riskyPct: pct(bucket.risky.cbm, bucket.totalCbm),
            normalPct: pct(bucket.normal.cbm, bucket.totalCbm),
            safePct: pct(bucket.safe.cbm, bucket.totalCbm),
            combinedRiskPct: pct(bucket.veryRisky.cbm + bucket.risky.cbm, bucket.totalCbm),
          },
          cartons: {
            veryRisky: bucket.veryRisky.cartons,
            risky: bucket.risky.cartons,
            normal: bucket.normal.cartons,
            safe: bucket.safe.cartons,
            veryRiskyPct: pct(bucket.veryRisky.cartons, bucket.totalCartons),
            riskyPct: pct(bucket.risky.cartons, bucket.totalCartons),
            normalPct: pct(bucket.normal.cartons, bucket.totalCartons),
            safePct: pct(bucket.safe.cartons, bucket.totalCartons),
            combinedRiskPct: pct(bucket.veryRisky.cartons + bucket.risky.cartons, bucket.totalCartons),
          },
          weight: {
            veryRisky: Math.round(bucket.veryRisky.weightKg),
            risky: Math.round(bucket.risky.weightKg),
            normal: Math.round(bucket.normal.weightKg),
            safe: Math.round(bucket.safe.weightKg),
            veryRiskyPct: pct(bucket.veryRisky.weightKg, bucket.totalWeightKg),
            riskyPct: pct(bucket.risky.weightKg, bucket.totalWeightKg),
            normalPct: pct(bucket.normal.weightKg, bucket.totalWeightKg),
            safePct: pct(bucket.safe.weightKg, bucket.totalWeightKg),
            combinedRiskPct: pct(bucket.veryRisky.weightKg + bucket.risky.weightKg, bucket.totalWeightKg),
          },
        };
      };

      const modelState = await getOrInitModelState();
      const [{ candidates }, containersList, predictedPlansList] = await Promise.all([
        buildEnrichedUnloadedStock(modelState),
        Container.find({})
          .sort({ loadingDate: -1, createdAt: -1 })
          .limit(45)
          .select('container containerNumber shippingLine warehouse loadingDate startDate eta actualDeliveryDate isDelivered isFinalized planStatus status shipmentCount totalQuantity totalVolume totalWeight')
          .lean(),
        LoadingPlanPrediction.find({ status: { $ne: 'Confirmed' } }).sort({ createdAt: -1 }).limit(10).lean(),
      ]);

      // 1. Warehouse Balance Stock Risk Analysis (by CBM, Cartons, Weight) + Space Utilization
      const overallWhBucket = makeTierBucket();
      const perWarehouseBuckets: Record<string, ReturnType<typeof makeTierBucket>> = {};
      const perGroupBuckets: Record<string, ReturnType<typeof makeTierBucket>> = {};
      const waitingAges: number[] = [];
      const waitingByWh: Record<string, number[]> = {};
      const elapsedByWh: Record<string, number[]> = {};

      for (const c of candidates) {
        const tier = classifyFourRiskTier(c.riskScore, c.cargoType, c.riskLevel);
        addTierMetrics(overallWhBucket, tier, c.availableCbm, c.availableQty, c.availableWeightKg);
        const whName = String(c.warehouse || 'UNKNOWN').toUpperCase().trim();
        if (!perWarehouseBuckets[whName]) perWarehouseBuckets[whName] = makeTierBucket();
        addTierMetrics(perWarehouseBuckets[whName], tier, c.availableCbm, c.availableQty, c.availableWeightKg);
        if (!perGroupBuckets[c.warehouseGroup]) perGroupBuckets[c.warehouseGroup] = makeTierBucket();
        addTierMetrics(perGroupBuckets[c.warehouseGroup], tier, c.availableCbm, c.availableQty, c.availableWeightKg);
        if (!c.dateAnomaly && c.fifoAgeDays >= 0) {
          waitingAges.push(c.fifoAgeDays);
          (waitingByWh[whName] ||= []).push(c.fifoAgeDays);
        }
      }

      // 2. Container-wise Risk & Loading Elapsed Time Analysis across ALL Statuses (Loading, In Transit, Delivered, Predicted)
      const contNames = (containersList as any[]).map((c) => c.container).filter(Boolean);
      const allContShips = contNames.length
        ? await Shipment.find({ container: { $in: contNames } })
            .select('container receipt warehouse date loadingDate quantity weight volume commodity english chinese type packaging mainMarka subMarka notes remarks isLabblerGoods status isDelivered')
            .lean()
        : [];

      const shipsByCont = new Map<string, any[]>();
      for (const s of allContShips as any[]) {
        const k = String(s.container || '').trim().toUpperCase();
        if (!shipsByCont.has(k)) shipsByCont.set(k, []);
        shipsByCont.get(k)!.push(s);
      }

      const globalElapsedSamples: Array<{ days: number; receipt: string; cbm: number; container: string }> = [];
      const containerRecords: any[] = [];

      for (const c of containersList as any[]) {
        const cAlias = String(c.container || '').trim().toUpperCase();
        const cShips = shipsByCont.get(cAlias) || [];
        const bucket = makeTierBucket();
        let riskScoreSum = 0;
        let riskScoreCnt = 0;

        const ldStr = String(c.loadingDate || c.startDate || '').slice(0, 10);
        const ldMs = /^\d{4}-\d{2}-\d{2}$/.test(ldStr) ? new Date(ldStr + 'T00:00:00Z').getTime() : NaN;
        const contDays: Array<{ days: number; receipt: string }> = [];

        for (const s of cShips) {
          const v = parseMetricNumber(s.volume);
          const w = parseMetricNumber(s.weight);
          const q = Math.max(1, parseInt(String(s.quantity || '1'), 10) || 1);
          const ev = evaluateItemCustomsRisk({
            commodity: s.commodity,
            english: s.english,
            chinese: s.chinese,
            notes: s.notes,
            remarks: s.remarks,
            packaging: s.packaging,
            type: s.type,
            isLabblerGoods: s.isLabblerGoods,
            mainMarka: s.mainMarka,
            subMarka: s.subMarka,
            warehouse: c.warehouse,
            remainingQuantity: q,
            quantity: q,
          });
          const tier = classifyFourRiskTier(ev.riskScore, ev.cargoType, ev.riskLevel);
          addTierMetrics(bucket, tier, v, q, w);
          riskScoreSum += ev.riskScore;
          riskScoreCnt++;

          const sLdStr = String(s.loadingDate || ldStr || '').slice(0, 10);
          const sLdMs = /^\d{4}-\d{2}-\d{2}$/.test(sLdStr) ? new Date(sLdStr + 'T00:00:00Z').getTime() : ldMs;
          const recStr = String(s.date || '').slice(0, 10);
          const recMs = /^\d{4}-\d{2}-\d{2}$/.test(recStr) ? new Date(recStr + 'T00:00:00Z').getTime() : NaN;
          if (!isNaN(sLdMs) && !isNaN(recMs)) {
            const diffDays = Math.round((sLdMs - recMs) / 86400000);
            if (diffDays >= 0 && diffDays <= 365) {
              const rNo = String(s.receipt || '');
              contDays.push({ days: diffDays, receipt: rNo });
              globalElapsedSamples.push({ days: diffDays, receipt: rNo, cbm: v, container: c.container });
              const sWh = String(s.warehouse || c.warehouse || 'UNKNOWN').toUpperCase().trim();
              if (sWh) (elapsedByWh[sWh] ||= []).push(diffDays);
            }
          }
        }

        const totCbm = Math.round((bucket.totalCbm || parseMetricNumber(c.totalVolume)) * 100) / 100;
        const totWt = Math.round(bucket.totalWeightKg || parseMetricNumber(c.totalWeight));
        const liveStatusRes = computeContainerStatus(c);
        const liveStatus = liveStatusRes?.status || '';
        let statusBucket: 'Loading' | 'In Transit' | 'Delivered' = 'In Transit';
        const hasActualCntr = Boolean(String(c.containerNumber || '').trim());
        if (c.isDelivered || /delivered/i.test(String(liveStatus || c.planStatus || c.status || ''))) {
          statusBucket = 'Delivered';
        } else if ((!c.isFinalized && !hasActualCntr) || /planning|draft|loading/i.test(String(c.planStatus || ''))) {
          statusBucket = 'Loading';
        }

        const dVals = contDays.map((d) => d.days);
        const avgD = dVals.length ? dVals.reduce((a, b) => a + b, 0) / dVals.length : 0;
        const stdD = dVals.length > 1
          ? Math.sqrt(dVals.reduce((a, b) => a + (b - avgD) ** 2, 0) / dVals.length)
          : 0;
        let minItem = contDays[0] || null;
        let maxItem = contDays[0] || null;
        for (const item of contDays) {
          if (!minItem || item.days < minItem.days) minItem = item;
          if (!maxItem || item.days > maxItem.days) maxItem = item;
        }

        containerRecords.push({
          container: c.container,
          containerNumber: c.containerNumber || '',
          warehouse: c.warehouse || '',
          warehouseGroup: resolveWarehouseGroup(c.warehouse || '').groupKey,
          statusBucket,
          rawStatus: liveStatus || c.planStatus || c.status || statusBucket,
          loadingDate: ldStr,
          spaceUtilPct: Math.round((totCbm / 68.0) * 1000) / 10,
          weightUtilPct: Math.round((totWt / 28000) * 1000) / 10,
          avgRiskScore: riskScoreCnt > 0 ? Math.round(riskScoreSum / riskScoreCnt) : 0,
          avgDaysToLoad: Math.round(avgD * 10) / 10,
          minDaysToLoad: minItem?.days ?? 0,
          minReceipt: minItem?.receipt || '',
          minReceiptCount: minItem ? contDays.filter((x) => x.days === minItem!.days).length : 0,
          maxDaysToLoad: maxItem?.days ?? 0,
          maxReceipt: maxItem?.receipt || '',
          maxReceiptCount: maxItem ? contDays.filter((x) => x.days === maxItem!.days).length : 0,
          stdDevDays: Math.round(stdD * 10) / 10,
          riskAnalysis: formatTierPercentages({
            ...bucket,
            totalCbm: totCbm || bucket.totalCbm,
            totalWeightKg: totWt || bucket.totalWeightKg,
          }),
        });
      }

      // Add Predicted Loading Plans into containerRecords
      (predictedPlansList as any[]).forEach((p, idx) => {
        const items = Array.isArray(p.items) ? p.items : [];
        const bucket = makeTierBucket();
        let riskScoreSum = 0;
        const ages: Array<{ days: number; receipt: string }> = [];

        for (const it of items) {
          const tier = classifyFourRiskTier(Number(it.riskScore || 15), String(it.cargoType || 'normal'), String(it.riskLevel || 'LOW'));
          addTierMetrics(bucket, tier, Number(it.plannedCbm || 0), Number(it.plannedQty || 0), Number(it.plannedWeightKg || 0));
          riskScoreSum += Number(it.riskScore || 15);
          if (it.fifoAgeDays !== undefined) {
            ages.push({ days: Number(it.fifoAgeDays || 0), receipt: String(it.receipt || '') });
          }
        }
        const avgD = ages.length ? ages.reduce((a, b) => a + b.days, 0) / ages.length : 0;
        const stdD = ages.length > 1 ? Math.sqrt(ages.reduce((a, b) => a + (b.days - avgD) ** 2, 0) / ages.length) : 0;
        let minItem = ages[0] || null;
        let maxItem = ages[0] || null;
        for (const a of ages) {
          if (!minItem || a.days < minItem.days) minItem = a;
          if (!maxItem || a.days > maxItem.days) maxItem = a;
        }
        containerRecords.unshift({
          container: `${p.suggestedPlanAlias} (P${idx + 1})`,
          containerNumber: '',
          warehouse: (p.warehouses || []).join(', '),
          warehouseGroup: p.warehouseGroup,
          statusBucket: 'Predicted',
          rawStatus: 'Predicted Plan',
          loadingDate: p.createdAt ? new Date(p.createdAt).toISOString().slice(0, 10) : '',
          spaceUtilPct: Math.round((bucket.totalCbm / 68.0) * 1000) / 10,
          weightUtilPct: Math.round((bucket.totalWeightKg / 28000) * 1000) / 10,
          avgRiskScore: items.length > 0 ? Math.round(riskScoreSum / items.length) : 0,
          avgDaysToLoad: Math.round(avgD * 10) / 10,
          minDaysToLoad: minItem?.days ?? 0,
          minReceipt: minItem?.receipt || '',
          minReceiptCount: minItem ? ages.filter((x) => x.days === minItem!.days).length : 0,
          maxDaysToLoad: maxItem?.days ?? 0,
          maxReceipt: maxItem?.receipt || '',
          maxReceiptCount: maxItem ? ages.filter((x) => x.days === maxItem!.days).length : 0,
          stdDevDays: Math.round(stdD * 10) / 10,
          riskAnalysis: formatTierPercentages(bucket),
        });
      });

      // 3. Loading Elapsed Time Global Statistical Breakdown (Mean, Min, Max, StdDev, StdError & Exact Receipt Counts)
      const nSamples = globalElapsedSamples.length;
      const gMean = nSamples > 0 ? globalElapsedSamples.reduce((a, b) => a + b.days, 0) / nSamples : 0;
      const gStdDev = nSamples > 1
        ? Math.sqrt(globalElapsedSamples.reduce((a, b) => a + (b.days - gMean) ** 2, 0) / nSamples)
        : 0;
      const gStdErr = nSamples > 0 ? gStdDev / Math.sqrt(nSamples) : 0;
      const gMin = nSamples > 0 ? Math.min(...globalElapsedSamples.map((s) => s.days)) : 0;
      const gMax = nSamples > 0 ? Math.max(...globalElapsedSamples.map((s) => s.days)) : 0;

      const minExactSamples = globalElapsedSamples.filter((s) => s.days === gMin);
      const minNearBandSamples = globalElapsedSamples.filter((s) => s.days <= gMin + 2);
      const maxExactSamples = globalElapsedSamples.filter((s) => s.days === gMax);
      const avgNearBandSamples = globalElapsedSamples.filter((s) => Math.abs(s.days - gMean) <= 3);
      const withinOneSigma = globalElapsedSamples.filter((s) => Math.abs(s.days - gMean) <= gStdDev);
      const earlyFast = globalElapsedSamples.filter((s) => s.days < gMean - gStdDev);
      const elevatedSlow = globalElapsedSamples.filter((s) => s.days > gMean + gStdDev && s.days <= gMean + 2 * gStdDev);
      const stdDevErrorOutliers = globalElapsedSamples.filter((s) => s.days > gMean + 2 * gStdDev);
      const aboveMeanPlusOneSigma = globalElapsedSamples.filter((s) => s.days > gMean + gStdDev);

      const histBuckets = [
        { label: '0-5d', min: 0, max: 5 },
        { label: '6-10d', min: 6, max: 10 },
        { label: '11-15d', min: 11, max: 15 },
        { label: '16-20d', min: 16, max: 20 },
        { label: '21-30d', min: 21, max: 30 },
        { label: '31-45d', min: 31, max: 45 },
        { label: '46+d', min: 46, max: 999 },
      ].map((b) => {
        const matches = globalElapsedSamples.filter((s) => s.days >= b.min && s.days <= b.max);
        return {
          label: b.label,
          receiptCount: matches.length,
          cbm: Math.round(matches.reduce((sum, m) => sum + m.cbm, 0) * 100) / 100,
        };
      });

      const wAvg = waitingAges.length ? waitingAges.reduce((a, b) => a + b, 0) / waitingAges.length : 0;
      const wStd = waitingAges.length > 1
        ? Math.sqrt(waitingAges.reduce((a, b) => a + (b - wAvg) ** 2, 0) / waitingAges.length)
        : 0;

      const ovWhFormatted = formatTierPercentages(overallWhBucket);
      const containersByStatusCounts = {
        Loading: containerRecords.filter((c) => c.statusBucket === 'Loading').length,
        'In Transit': containerRecords.filter((c) => c.statusBucket === 'In Transit').length,
        Delivered: containerRecords.filter((c) => c.statusBucket === 'Delivered').length,
        Predicted: containerRecords.filter((c) => c.statusBucket === 'Predicted').length,
      };

      const warehouseMovement = Array.from(
        new Set([...Object.keys(perWarehouseBuckets), ...Object.keys(elapsedByWh), ...Object.keys(waitingByWh)])
      )
        .filter((w) => w && w !== 'UNKNOWN')
        .map((wh) => {
          const eArr = elapsedByWh[wh] || [];
          const wArr = waitingByWh[wh] || [];
          const eAvg = eArr.length ? eArr.reduce((a, b) => a + b, 0) / eArr.length : 0;
          const eStd = eArr.length > 1 ? Math.sqrt(eArr.reduce((a, b) => a + (b - eAvg) ** 2, 0) / eArr.length) : 0;
          const wAvgWh = wArr.length ? wArr.reduce((a, b) => a + b, 0) / wArr.length : 0;
          return {
            warehouse: wh,
            loadedSamplesCount: eArr.length,
            avgDaysToLoad: Math.round(eAvg * 10) / 10,
            minDaysToLoad: eArr.length ? Math.min(...eArr) : 0,
            maxDaysToLoad: eArr.length ? Math.max(...eArr) : 0,
            stdDevDaysToLoad: Math.round(eStd * 10) / 10,
            waitingCount: wArr.length,
            waitingAvgDays: Math.round(wAvgWh * 10) / 10,
            waitingMaxDays: wArr.length ? Math.max(...wArr) : 0,
          };
        });

      return NextResponse.json({
        success: true,
        warehouseMovement,
        warehouseRiskAnalysis: {
          overall: {
            ...ovWhFormatted,
            containersNeededBy68Cbm: Math.round((ovWhFormatted.totalCbm / 68.0) * 10) / 10,
            containersNeededBy28Ton: Math.round((ovWhFormatted.totalWeightKg / 28000) * 10) / 10,
            avgBalanceDensityKgPerCbm: ovWhFormatted.totalCbm > 0 ? Math.round(ovWhFormatted.totalWeightKg / ovWhFormatted.totalCbm) : 0,
          },
          byWarehouse: Object.entries(perWarehouseBuckets).map(([warehouse, b]) => {
            const fmt = formatTierPercentages(b);
            return {
              warehouse,
              ...fmt,
              containersNeededBy68Cbm: Math.round((fmt.totalCbm / 68.0) * 10) / 10,
              containersNeededBy28Ton: Math.round((fmt.totalWeightKg / 28000) * 10) / 10,
            };
          }),
          byGroup: Object.entries(perGroupBuckets).map(([warehouseGroup, b]) => {
            const fmt = formatTierPercentages(b);
            return {
              warehouseGroup,
              ...fmt,
              containersNeededBy68Cbm: Math.round((fmt.totalCbm / 68.0) * 10) / 10,
              containersNeededBy28Ton: Math.round((fmt.totalWeightKg / 28000) * 10) / 10,
            };
          }),
        },
        containersByStatus: containerRecords,
        statusCounts: containersByStatusCounts,
        loadingTimeStats: {
          totalSampleReceipts: nSamples,
          avgDays: Math.round(gMean * 10) / 10,
          stdDevDays: Math.round(gStdDev * 10) / 10,
          stdErrorDays: Math.round(gStdErr * 100) / 100,
          minDays: gMin,
          minExactReceiptCount: minExactSamples.length,
          minNearBandReceiptCount: minNearBandSamples.length,
          minSampleReceipts: minExactSamples.slice(0, 6).map((s) => s.receipt),
          maxDays: gMax,
          maxExactReceiptCount: maxExactSamples.length,
          maxOutlierReceiptCount: aboveMeanPlusOneSigma.length,
          maxSampleReceipts: maxExactSamples.slice(0, 6).map((s) => s.receipt),
          avgNearBandReceiptCount: avgNearBandSamples.length,
          withinOneSigmaCount: withinOneSigma.length,
          withinOneSigmaPct: nSamples > 0 ? Math.round((withinOneSigma.length / nSamples) * 1000) / 10 : 0,
          earlyFastCount: earlyFast.length,
          elevatedSlowCount: elevatedSlow.length,
          stdDevErrorOutlierCount: stdDevErrorOutliers.length,
          aboveOneSigmaErrorCount: aboveMeanPlusOneSigma.length,
          aboveOneSigmaErrorPct: nSamples > 0 ? Math.round((aboveMeanPlusOneSigma.length / nSamples) * 1000) / 10 : 0,
          histogram: histBuckets,
          waitingStockAge: {
            receiptCount: waitingAges.length,
            avgDays: Math.round(wAvg * 10) / 10,
            minDays: waitingAges.length ? Math.min(...waitingAges) : 0,
            maxDays: waitingAges.length ? Math.max(...waitingAges) : 0,
            stdDevDays: Math.round(wStd * 10) / 10,
          },
        },
      });
    }

    const includeStock = searchParams.get('includeStock') !== 'false';
    const stockOnly = searchParams.get('stockOnly') === '1';

    let modelState: any = null;
    if (!includeStock) {
      modelState = await LoadingPlanModelState.findOne({ modelKey: 'primary_loading_plan_model' })
        .select('-nlpModel -rlPolicy -gnnModel -clusteringModel -anomalyDetection -tfModelWeights.layerSpecs -featureWeights.logisticCoefficients -featureWeights.classifierFeatureImportances -featureWeights.splitRegressorImportances -featureWeights.markaLoadRates')
        .lean();
    }
    if (!modelState) {
      modelState = await getOrInitModelState();
    }

    const [predictions, recentContainers] = stockOnly
      ? [[], []]
      : await Promise.all([
          LoadingPlanPrediction.find({}).sort({ createdAt: -1 }).limit(30).lean(),
          Container.find({})
            .sort({ loadingDate: -1, createdAt: -1 })
            .limit(25)
            .select('container containerNumber shippingLine warehouse loadingDate startDate planStatus shipmentCount totalQuantity totalVolume totalWeight')
            .lean(),
        ]);

    // Compute Container-wise Charts Telemetry (Space vs Weight %, Time-to-Load Avg/Min/Max, % Risk & Very Risky/Normal/Safe breakdown)
    let containerAnalytics: any[] = [];
    if (!stockOnly && recentContainers.length > 0) {
      const topRecent = (recentContainers as any[]).slice(0, 12);
      const topNames = topRecent.map((c) => c.container).filter(Boolean);
      const topShips = topNames.length
        ? await Shipment.find({ container: { $in: topNames } })
            .select('container receipt date loadingDate quantity weight volume commodity english chinese type packaging mainMarka subMarka notes remarks isLabblerGoods')
            .lean()
        : [];

      const byCont = new Map<string, any[]>();
      for (const s of topShips as any[]) {
        const k = String(s.container || '').trim().toUpperCase();
        if (!byCont.has(k)) byCont.set(k, []);
        byCont.get(k)!.push(s);
      }

      containerAnalytics = topRecent.map((c) => {
        const cAlias = String(c.container || '').trim().toUpperCase();
        const cShips = byCont.get(cAlias) || [];
        let cbm = 0;
        let wt = 0;
        let riskyCbm = 0;
        let veryRiskyCbm = 0;
        let normalModCbm = 0;
        let safeCbm = 0;
        let riskScoreSum = 0;
        let riskScoreCnt = 0;

        const ldStr = String(c.loadingDate || c.startDate || '').slice(0, 10);
        const ldMs = /^\d{4}-\d{2}-\d{2}$/.test(ldStr) ? new Date(ldStr + 'T00:00:00Z').getTime() : NaN;
        let minDays: number | null = null;
        let maxDays: number | null = null;
        let minReceipt = '';
        let maxReceipt = '';
        let daysSum = 0;
        let daysCnt = 0;

        for (const s of cShips) {
          const v = parseMetricNumber(s.volume);
          const w = parseMetricNumber(s.weight);
          const q = Math.max(1, parseInt(String(s.quantity || '1'), 10) || 1);
          cbm += v;
          wt += w;

          const ev = evaluateItemCustomsRisk({
            commodity: s.commodity,
            english: s.english,
            chinese: s.chinese,
            notes: s.notes,
            remarks: s.remarks,
            packaging: s.packaging,
            type: s.type,
            isLabblerGoods: s.isLabblerGoods,
            mainMarka: s.mainMarka,
            subMarka: s.subMarka,
            warehouse: c.warehouse,
            remainingQuantity: q,
            quantity: q,
          });
          riskScoreSum += ev.riskScore;
          riskScoreCnt++;
          if (ev.isRisky || ev.cargoType !== 'normal') riskyCbm += v;

          if (ev.riskLevel === 'CRITICAL' || ev.riskLevel === 'HIGH' || ev.riskScore >= 60) {
            veryRiskyCbm += v;
          } else if (ev.riskLevel === 'MEDIUM' || ev.riskScore >= 35) {
            normalModCbm += v;
          } else {
            safeCbm += v;
          }

          const recStr = String(s.date || '').slice(0, 10);
          const recMs = /^\d{4}-\d{2}-\d{2}$/.test(recStr) ? new Date(recStr + 'T00:00:00Z').getTime() : NaN;
          if (!isNaN(ldMs) && !isNaN(recMs)) {
            const diffDays = Math.round((ldMs - recMs) / 86400000);
            if (diffDays >= 0 && diffDays <= 365) {
              daysSum += diffDays;
              daysCnt++;
              if (minDays === null || diffDays < minDays) {
                minDays = diffDays;
                minReceipt = String(s.receipt || '');
              }
              if (maxDays === null || diffDays > maxDays) {
                maxDays = diffDays;
                maxReceipt = String(s.receipt || '');
              }
            }
          }
        }

        const totCbm = Math.round((cbm || parseMetricNumber(c.totalVolume)) * 100) / 100;
        const totWt = Math.round(wt || parseMetricNumber(c.totalWeight));
        const denomCbm = Math.max(0.01, cbm);
        return {
          container: c.container,
          warehouseGroup: resolveWarehouseGroup(c.warehouse || '').groupKey,
          loadingDate: ldStr || '',
          itemCount: cShips.length,
          totalCbm: totCbm,
          totalWeightKg: totWt,
          spaceUtilPct: Math.round((totCbm / 68.0) * 1000) / 10,
          weightUtilPct: Math.round((totWt / 28000) * 1000) / 10,
          avgDaysToLoad: daysCnt > 0 ? Math.round((daysSum / daysCnt) * 10) / 10 : 0,
          minDaysToLoad: minDays ?? 0,
          minReceipt,
          maxDaysToLoad: maxDays ?? 0,
          maxReceipt,
          riskPct: cbm > 0 ? Math.round((riskyCbm / denomCbm) * 1000) / 10 : 0,
          avgRiskScore: riskScoreCnt > 0 ? Math.round(riskScoreSum / riskScoreCnt) : 0,
          veryRiskyPct: cbm > 0 ? Math.round((veryRiskyCbm / denomCbm) * 1000) / 10 : 0,
          normalPct: cbm > 0 ? Math.round((normalModCbm / denomCbm) * 1000) / 10 : 0,
          safePct: cbm > 0 ? Math.round((safeCbm / denomCbm) * 1000) / 10 : 0,
        };
      });
    }

    let stockSummary: any = null;
    if (includeStock) {
      const { candidates, newsAlertActive, lastContainersSummary } = await buildEnrichedUnloadedStock(modelState);
      const groups: Record<string, any> = {};
      for (const c of candidates) {
        if (!groups[c.warehouseGroup]) {
          groups[c.warehouseGroup] = {
            warehouseGroup: c.warehouseGroup,
            label: c.groupLabel,
            warehouses: new Set<string>(),
            receiptCount: 0,
            totalQty: 0,
            totalCbm: 0,
            totalWeightKg: 0,
            riskyCount: 0,
            riskyCbm: 0,
            earliestDate: c.date,
            estimatedContainersNeeded: 0,
            topFifoItems: [],
          };
        }
        const g = groups[c.warehouseGroup];
        g.warehouses.add(c.warehouse);
        g.receiptCount++;
        g.totalQty += c.availableQty;
        g.totalCbm += c.availableCbm;
        g.totalWeightKg += c.availableWeightKg;
        if (c.isRisky) {
          g.riskyCount++;
          g.riskyCbm += c.availableCbm;
        }
        if (!c.dateAnomaly && c.date < g.earliestDate) {
          g.earliestDate = c.date;
        }
        if (g.topFifoItems.length < 40) {
          g.topFifoItems.push({
            receiptId: c.receiptId,
            receipt: c.receipt,
            warehouse: c.warehouse,
            date: c.date,
            dateAnomaly: c.dateAnomaly,
            fifoAgeDays: c.fifoAgeDays,
            fifoRank: c.fifoRank,
            party: c.party,
            mainMarka: c.mainMarka,
            subMarka: c.subMarka,
            packaging: c.packaging,
            commodity: c.english,
            chinese: c.chinese,
            itemUse: c.itemUse,
            hsnCode: c.hsnCode,
            notes: c.notes,
            remarks: c.remarks,
            isLabblerGoods: c.isLabblerGoods,
            cargoType: c.cargoType,
            riskLevel: c.riskLevel,
            riskScore: c.riskScore,
            indiaCustomsRule: c.indiaCustomsRule,
            chinaCustomsRule: c.chinaCustomsRule,
            availableQty: c.availableQty,
            availableCbm: c.availableCbm,
            availableWeightKg: c.availableWeightKg,
            densityKgPerCbm: c.densityKgPerCbm,
            mlPredictedLoadProb: c.mlPredictedLoadProb,
            mlPredictedSplitRatio: c.mlPredictedSplitRatio,
          });
        }
      }

      const formattedGroups = Object.values(groups).map((g: any) => ({
        ...g,
        warehouses: Array.from(g.warehouses),
        totalCbm: Math.round(g.totalCbm * 100) / 100,
        totalWeightKg: Math.round(g.totalWeightKg * 10) / 10,
        riskyCbm: Math.round(g.riskyCbm * 100) / 100,
        estimatedContainersNeeded: Math.max(1, Math.ceil(Math.max(g.totalCbm / 67.7, g.totalWeightKg / 28000))),
      }));

      const balanceStockRows = [...candidates]
        .sort((a, b) => a.effectiveSortDateMs - b.effectiveSortDateMs)
        .map((c) => ({
          receiptId: c.receiptId,
          receipt: c.receipt,
          warehouse: c.warehouse,
          warehouseGroup: c.warehouseGroup,
          date: c.date,
          effectiveSortDateMs: c.effectiveSortDateMs,
          party: c.party,
          chinese: c.chinese || '',
          english: c.english || c.commodity || '',
          packaging: c.packaging || 'Carton',
          availableQty: c.availableQty,
          availableWeightKg: c.availableWeightKg,
          availableCbm: c.availableCbm,
          mainMarka: c.mainMarka || '',
          subMarka: c.subMarka || '',
          riskLevel: c.riskLevel || 'LOW',
          riskScore: c.riskScore ?? 15,
          cargoType: c.cargoType || 'normal',
        }));

      stockSummary = {
        totalUnloadedReceipts: candidates.length,
        newsAlertActive,
        groups: formattedGroups,
        lastContainersSummary,
        balanceStockRows,
      };
    }

    return NextResponse.json({
      success: true,
      modelState: sanitizeModelStateForClient(modelState),
      stockSummary,
      predictions,
      containerAnalytics,
      recentContainers: (recentContainers as any[]).map((c) => ({
        container: c.container,
        containerNumber: c.containerNumber || '',
        shippingLine: c.shippingLine || '',
        warehouse: c.warehouse,
        warehouseGroup: resolveWarehouseGroup(c.warehouse || '').groupKey,
        loadingDate: c.loadingDate || '',
        planStatus: c.planStatus || 'Planning',
        shipmentCount: c.shipmentCount || 0,
        totalQuantity: c.totalQuantity || 0,
        totalVolume: c.totalVolume || '',
        totalWeight: c.totalWeight || '',
      })),
    });
  } catch (error: any) {
    console.error('[ML Loading Plan GET Error]:', error);
    return NextResponse.json({ error: error?.message || 'Failed to load ML loading plan status' }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  if (!isStaffOrAdminAuthenticated(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    await connectToDatabase();
    const body = await req.json();
    const action = body?.action;
    const user = getAuthenticatedUser(req);

    // 1. Train / Retrain ML Model (Scikit-Learn + IsolationForest + NLP + KMeans + RL + GNN + TensorFlow.js)
    if (action === 'train') {
      let pythonRan = false;
      let pythonOutput = '';
      try {
        const scriptPath = path.join(process.cwd(), 'ml', 'train_loading_plan_model.py');
        const { stdout } = await execFileAsync('py', [scriptPath], { timeout: 25000 });
        pythonRan = true;
        pythonOutput = stdout?.slice(-600) || '';
      } catch (pyErr: any) {
        console.warn('[ML Loading Plan] Python training skipped/unavailable, using TypeScript ensemble trainer:', pyErr?.message);
      }

      // Always run TS trainer so partyLoadRates, full warehouse anomaly categoryStats & 4-priority stats stay synced
      await trainLoadingPlanModelInTs();
      await trainAndPersistTfModel().catch((e) => console.warn('[TF.js Train] Non-fatal:', e?.message));
      await matchAndLearnFromActualPlans({ allowDivergentGroupMatch: true }).catch((e) =>
        console.warn('[Feedback Match] Non-fatal:', e?.message)
      );
      const modelState = await getOrInitModelState();
      return NextResponse.json({
        success: true,
        pythonTrained: pythonRan,
        pythonOutput,
        modelState: sanitizeModelStateForClient(modelState),
        message: pythonRan
          ? 'All ML models (Ensemble, RL Q-Learning, IsolationForest Anomaly, NLP, KMeans Clustering, 2-Hop GNN & TensorFlow.js) retrained successfully.'
          : 'TypeScript Ensemble + TensorFlow.js neural model retrained successfully from historical loading plans & live API feeds.',
      });
    }

    // 2. Predict New Loading Plan(s)
    if (action === 'predict') {
      let learningReflectedCount = 0;
      if (body.reflectAllLearning) {
        await trainLoadingPlanModelInTs().catch((e) => console.warn('[Predict Auto-Train] Non-fatal:', e?.message));
        const fbSync = await matchAndLearnFromActualPlans({ allowDivergentGroupMatch: true }).catch(() => null);
        learningReflectedCount = Number(fbSync?.matchedCount || 0);
        await Promise.race([
          trainAndPersistTfModel().catch(() => null),
          new Promise((resolve) => setTimeout(resolve, 2500)),
        ]);
      }

      const predResult = await predictNewLoadingPlans({
        warehouseGroup: body.warehouseGroup || 'ALL',
        selectedWarehouses: Array.isArray(body.selectedWarehouses) ? body.selectedWarehouses : undefined,
        warehouseContainerCounts:
          body.warehouseContainerCounts && typeof body.warehouseContainerCounts === 'object'
            ? body.warehouseContainerCounts
            : undefined,
        targetCbm: body.targetCbm !== undefined ? Number(body.targetCbm) : undefined,
        maxCbm: body.maxCbm !== undefined ? Number(body.maxCbm) : undefined,
        spaceUtilizationPct: body.spaceUtilizationPct !== undefined ? Number(body.spaceUtilizationPct) : undefined,
        weightUtilizationPct: body.weightUtilizationPct !== undefined ? Number(body.weightUtilizationPct) : undefined,
        tareWeightKg: body.tareWeightKg !== undefined ? Number(body.tareWeightKg) : undefined,
        targetMaxPayloadKg: body.targetMaxPayloadKg !== undefined ? Number(body.targetMaxPayloadKg) : undefined,
        hardMaxPayloadKg: body.hardMaxPayloadKg !== undefined ? Number(body.hardMaxPayloadKg) : undefined,
        maxGrossWeightKg: body.maxGrossWeightKg !== undefined ? Number(body.maxGrossWeightKg) : undefined,
        fifoWeight: body.fifoWeight !== undefined ? Number(body.fifoWeight) : undefined,
        customerVelocityWeight: body.customerVelocityWeight !== undefined ? Number(body.customerVelocityWeight) : undefined,
        spaceWeightBalance: body.spaceWeightBalance !== undefined ? Number(body.spaceWeightBalance) : undefined,
        riskSplitEnabled: body.riskSplitEnabled !== undefined ? Boolean(body.riskSplitEnabled) : true,
        maxRiskyCbmRatio: body.maxRiskyCbmRatio !== undefined ? Number(body.maxRiskyCbmRatio) : undefined,
        containersPerGroup: body.containersPerGroup !== undefined ? Number(body.containersPerGroup) : 2,
        createdBy: user?.username || 'admin',
      });

      // Optionally generate AI Customs & Loading Agent review in parallel (with fast deterministic fallback)
      if (body.withAiReview && predResult.plans.length > 0) {
        await Promise.all(
          predResult.plans.slice(0, 2).map(async (p: any) => {
            const review = await generateAiCustomsReview(p, 4500).catch(() => buildDeterministicCustomsReview(p));
            if (review) {
              p.aiAgentReview = review;
              await LoadingPlanPrediction.findByIdAndUpdate(p._id, { $set: { aiAgentReview: review } }).catch(() => {});
            }
          })
        );
      }

      const freshModelState = body.reflectAllLearning ? await getOrInitModelState().catch(() => null) : null;

      return NextResponse.json({
        success: true,
        ...predResult,
        learningReflectedCount,
        ...(freshModelState ? { modelState: sanitizeModelStateForClient(freshModelState) } : {}),
        message: body.reflectAllLearning
          ? `Reflected all ML learning (${learningReflectedCount} plan calibration match(es)) & generated ${predResult.plans.length} optimal 40ft loading plan(s).`
          : `Generated ${predResult.plans.length} optimal 40ft loading plan(s) from unloaded warehouse stock.`,
      });
    }

    // 3. AI Customs & Loading Agent Review on a specific prediction
    if (action === 'ai-review') {
      const { predictionId } = body;
      if (!predictionId) {
        return NextResponse.json({ error: 'predictionId is required' }, { status: 400 });
      }
      const pred: any = await LoadingPlanPrediction.findById(predictionId);
      if (!pred) {
        return NextResponse.json({ error: 'Predicted loading plan not found' }, { status: 404 });
      }
      const review = await generateAiCustomsReview(pred.toObject());
      pred.aiAgentReview = review;
      await pred.save();
      return NextResponse.json({ success: true, aiAgentReview: review, prediction: pred });
    }

    // 4. Closed-Loop Feedback Match & Learn from Actual DB Loading Plans
    if (action === 'match-feedback') {
      const matchResult = await matchAndLearnFromActualPlans({
        predictionId: body.predictionId,
        actualContainerAlias: body.actualContainerAlias,
        allowDivergentGroupMatch: true,
      });
      return NextResponse.json({
        success: true,
        ...matchResult,
        modelState: sanitizeModelStateForClient(matchResult.modelState),
        message:
          matchResult.matchedCount > 0
            ? `Matched ${matchResult.matchedCount} predicted plan(s) with actual DB containers and updated ML calibration weights.`
            : 'No new matching actual container plans found yet. Create/load a container in DB or select a container manually to match.',
      });
    }

    // 5. Confirm & Apply Predicted Loading Plan directly into DB (Container + Shipments + WarehouseReceipt updates)
    if (action === 'confirm-apply') {
      if (!isSuperAdminAuthenticated(req)) {
        return NextResponse.json(
          { error: 'Forbidden: Creating/modifying loading plans in DB requires Super Admin permission.' },
          { status: 403 }
        );
      }

      const { predictionId, containerAlias, itemsOverride, loadingDate } = body;
      if (!predictionId) {
        return NextResponse.json({ error: 'predictionId is required' }, { status: 400 });
      }

      const pred: any = await LoadingPlanPrediction.findById(predictionId);
      if (!pred) {
        return NextResponse.json({ error: 'Predicted loading plan not found' }, { status: 404 });
      }

      const cleanAlias = String(containerAlias || pred.suggestedPlanAlias || '').trim().toUpperCase();
      if (!cleanAlias) {
        return NextResponse.json({ error: 'Target Container / Plan alias is required' }, { status: 400 });
      }

      const existingContainer = await Container.findOne({
        container: new RegExp(`^${cleanAlias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'),
      });
      if (existingContainer) {
        return NextResponse.json(
          { error: `Container / Plan '${cleanAlias}' already exists. Choose a new unique alias (e.g. USSI-369).` },
          { status: 400 }
        );
      }

      const itemsToLoad = Array.isArray(itemsOverride) && itemsOverride.length > 0 ? itemsOverride : pred.items || [];
      if (itemsToLoad.length === 0) {
        return NextResponse.json({ error: 'No cargo items to load in this plan.' }, { status: 400 });
      }

      const primaryWh = pred.warehouseGroup === 'YIWU_GROUP' ? 'Yiwu' : pred.warehouses?.[0] || 'RS-21';
      const newContainer = await Container.create({
        container: cleanAlias,
        planNumber: cleanAlias,
        containerNumber: '',
        shippingLine: 'MSC',
        warehouse: primaryWh,
        loadingDate: loadingDate ? String(loadingDate).trim() : '',
        planStatus: 'Planning',
        isFinalized: false,
        shippedFrom: pred.warehouseGroup === 'YIWU_GROUP' ? 'AS-14 / YW-55, Yiwu, China' : `${primaryWh}, China`,
        shippedTo: 'Nhava Sheva / Mundra, India',
        currentLocation: `Planning at ${primaryWh}`,
        status: 'Pending',
        eta: 'Pending',
        destinationDate: 'N/A',
        totalQuantity: 0,
        shipmentCount: 0,
      });

      let loadedCount = 0;
      let totalLoadedQty = 0;
      let totalLoadedCbm = 0;
      let totalLoadedWt = 0;
      const skippedErrors: string[] = [];

      for (const it of itemsToLoad) {
        const qty = parseInt(String(it.plannedQty || 0), 10);
        if (!qty || qty <= 0) continue;

        let whReceipt: any = it.receiptId ? await WarehouseReceipt.findById(it.receiptId) : null;
        if (!whReceipt && it.receipt) {
          whReceipt = await WarehouseReceipt.findOne({
            receipt: it.receipt,
            warehouse: it.warehouse,
          });
        }
        if (!whReceipt) {
          skippedErrors.push(`Receipt #${it.receipt} not found`);
          continue;
        }

        // Compute current remaining stock
        const activeShips = await Shipment.find({
          $or: [
            { receiptId: whReceipt._id },
            { receipt: whReceipt.receipt, warehouse: whReceipt.warehouse },
          ],
        }).lean();
        const actualLoadedSoFar = activeShips.reduce((sum: number, s: any) => sum + (parseInt(String(s.quantity || 0), 10) || 0), 0);
        const availQty = Math.max(0, (whReceipt.quantity || 0) - actualLoadedSoFar);
        const loadQty = Math.min(qty, availQty);
        if (loadQty <= 0) {
          skippedErrors.push(`Receipt #${whReceipt.receipt} has 0 remaining stock`);
          continue;
        }

        const scale = loadQty / qty;
        const loadCbm = Math.round((Number(it.plannedCbm || 0) * scale) * 1000) / 1000;
        const loadWt = Math.round((Number(it.plannedWeightKg || 0) * scale) * 100) / 100;
        const isSplitOp = loadQty < whReceipt.quantity || activeShips.length > 0;

        const newShipment = await Shipment.create({
          receipt: whReceipt.receipt,
          receiptId: whReceipt._id,
          container: newContainer.container,
          containerNumber: '',
          shippingLine: newContainer.shippingLine || 'MSC',
          quantity: String(loadQty),
          originalTotalQuantity: String(whReceipt.quantity),
          isSplit: isSplitOp,
          splitIndex: activeShips.length + 1,
          weight: String(loadWt),
          volume: String(loadCbm),
          commodity: whReceipt.commodity || it.english || 'Goods',
          chinese: whReceipt.chinese || '',
          english: whReceipt.english || whReceipt.commodity || it.english || 'Goods',
          packaging: whReceipt.packaging || '',
          mainMarka: whReceipt.mainMarka || '',
          subMarka: whReceipt.subMarka || '',
          warehouse: whReceipt.warehouse,
          warehouseEntry: whReceipt.warehouseEntry || '',
          date: whReceipt.date || '',
          loadingDate: loadingDate ? String(loadingDate).trim() : '',
          party: whReceipt.party || '',
          type: it.cargoType || whReceipt.type || 'normal',
          rate: whReceipt.rate || '',
          rateFixed: Boolean(whReceipt.rateFixed),
          totalCost: whReceipt.totalCost || whReceipt.cost || '',
          cost: whReceipt.cost || whReceipt.totalCost || '',
          remarks: whReceipt.remarks || whReceipt.notes || '',
          isLabblerGoods: Boolean(whReceipt.isLabblerGoods),
          eta: 'Pending',
          status: computeContainerStatus(newContainer).status,
          uploadedAt: new Date(),
        });

        whReceipt.loadedQuantity = actualLoadedSoFar + loadQty;
        whReceipt.remainingQuantity = Math.max(0, whReceipt.quantity - whReceipt.loadedQuantity);
        const origCbm = parseMetricNumber(whReceipt.volume);
        const origWt = parseMetricNumber(whReceipt.weight);
        const newLoadedCbm = Number(((parseMetricNumber(whReceipt.loadedVolume) || 0) + loadCbm).toFixed(3));
        const newLoadedWt = Number(((parseMetricNumber(whReceipt.loadedWeight) || 0) + loadWt).toFixed(3));
        whReceipt.loadedVolume = newLoadedCbm;
        whReceipt.remainingVolume = Math.max(0, Number((origCbm - newLoadedCbm).toFixed(3)));
        whReceipt.loadedWeight = newLoadedWt;
        whReceipt.remainingWeight = Math.max(0, Number((origWt - newLoadedWt).toFixed(3)));
        whReceipt.balanceItem = {
          name: whReceipt.english || whReceipt.commodity || 'General Goods',
          ctn: whReceipt.remainingQuantity,
          cbm: whReceipt.remainingVolume,
          weight: whReceipt.remainingWeight,
        };
        whReceipt.loadedItems = [
          ...(Array.isArray(whReceipt.loadedItems) ? whReceipt.loadedItems : []),
          {
            name: whReceipt.english || whReceipt.commodity || 'Goods',
            ctn: loadQty,
            cbm: loadCbm,
            weight: loadWt,
            container: newContainer.container,
            shipmentId: newShipment._id,
          },
        ];
        whReceipt.status = whReceipt.remainingQuantity === 0 ? 'Fully Loaded' : 'Partially Loaded';
        whReceipt.stockstatus = whReceipt.remainingQuantity === 0 ? 'Dispatched' : 'Partially Dispatched';
        await whReceipt.save();

        loadedCount++;
        totalLoadedQty += loadQty;
        totalLoadedCbm += loadCbm;
        totalLoadedWt += loadWt;
      }

      newContainer.shipmentCount = loadedCount;
      newContainer.totalQuantity = totalLoadedQty;
      newContainer.totalVolume = String(Math.round(totalLoadedCbm * 100) / 100);
      newContainer.totalWeight = String(Math.round(totalLoadedWt * 10) / 10);
      await newContainer.save();

      pred.status = 'Confirmed';
      pred.appliedContainer = newContainer.container;
      pred.appliedAt = new Date();
      await pred.save();

      // Trigger closed-loop feedback match immediately so any user edits improve the ML model!
      const matchOutcome = await matchAndLearnFromActualPlans({
        predictionId: String(pred._id),
        actualContainerAlias: newContainer.container,
      }).catch(() => null);

      return NextResponse.json({
        success: true,
        container: newContainer.container,
        loadedCount,
        totalLoadedQty,
        totalLoadedCbm: Math.round(totalLoadedCbm * 100) / 100,
        totalLoadedWt: Math.round(totalLoadedWt * 10) / 10,
        skippedErrors,
        matchOutcome,
        message: `Created Loading Plan '${newContainer.container}' in DB with ${loadedCount} items (${totalLoadedQty} CTN, ${Math.round(totalLoadedCbm * 100) / 100} CBM, ${Math.round(totalLoadedWt)} kg). ML model learned from your confirmed plan!`,
      });
    }

    // 6. Delete a saved prediction
    if (action === 'delete-prediction') {
      const { predictionId } = body;
      if (predictionId) {
        await LoadingPlanPrediction.findByIdAndDelete(predictionId);
      }
      return NextResponse.json({ success: true });
    }

    return NextResponse.json({ error: `Unsupported action '${action}'` }, { status: 400 });
  } catch (error: any) {
    console.error('[ML Loading Plan POST Error]:', error);
    return NextResponse.json({ error: error?.message || 'ML loading plan operation failed' }, { status: 500 });
  }
}
