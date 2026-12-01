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
import { resolveWarehouseGroup } from '@/lib/customsRulesEngine';

const execFileAsync = promisify(execFile);

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function sanitizeModelStateForClient(modelState: any) {
  if (!modelState) return null;
  const { nlpModel, rlPolicy, gnnModel, clusteringModel, anomalyDetection, tfModelWeights, featureWeights, ...rest } = modelState;
  return {
    ...rest,
    tfModelWeights: tfModelWeights ? { modelVersion: tfModelWeights.modelVersion || 'tfjs-loading-risk-v1.0', trainedAt: tfModelWeights.trainedAt } : null,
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
    const includeStock = searchParams.get('includeStock') !== 'false';

    const modelState = await getOrInitModelState();
    const [predictions, recentContainers] = await Promise.all([
      LoadingPlanPrediction.find({}).sort({ createdAt: -1 }).limit(30).lean(),
      Container.find({}).sort({ loadingDate: -1, createdAt: -1 }).limit(25).select('container warehouse loadingDate planStatus shipmentCount totalQuantity').lean(),
    ]);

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

      stockSummary = {
        totalUnloadedReceipts: candidates.length,
        newsAlertActive,
        groups: formattedGroups,
        lastContainersSummary,
      };
    }

    return NextResponse.json({
      success: true,
      modelState: sanitizeModelStateForClient(modelState),
      stockSummary,
      predictions,
      recentContainers: (recentContainers as any[]).map((c) => ({
        container: c.container,
        warehouse: c.warehouse,
        warehouseGroup: resolveWarehouseGroup(c.warehouse || '').groupKey,
        loadingDate: c.loadingDate || '',
        planStatus: c.planStatus || 'Planning',
        shipmentCount: c.shipmentCount || 0,
        totalQuantity: c.totalQuantity || 0,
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
        const { stdout } = await execFileAsync('py', [scriptPath], { timeout: 90000 });
        pythonRan = true;
        pythonOutput = stdout?.slice(-600) || '';
      } catch (pyErr: any) {
        console.warn('[ML Loading Plan] Python training skipped/unavailable, using TypeScript ensemble trainer:', pyErr?.message);
      }

      if (!pythonRan) {
        await trainLoadingPlanModelInTs();
      }
      await trainAndPersistTfModel().catch((e) => console.warn('[TF.js Train] Non-fatal:', e?.message));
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
      const predResult = await predictNewLoadingPlans({
        warehouseGroup: body.warehouseGroup || 'ALL',
        selectedWarehouses: Array.isArray(body.selectedWarehouses) ? body.selectedWarehouses : undefined,
        warehouseContainerCounts:
          body.warehouseContainerCounts && typeof body.warehouseContainerCounts === 'object'
            ? body.warehouseContainerCounts
            : undefined,
        targetCbm: body.targetCbm !== undefined ? Number(body.targetCbm) : undefined,
        maxCbm: body.maxCbm !== undefined ? Number(body.maxCbm) : undefined,
        tareWeightKg: body.tareWeightKg !== undefined ? Number(body.tareWeightKg) : undefined,
        targetMaxPayloadKg: body.targetMaxPayloadKg !== undefined ? Number(body.targetMaxPayloadKg) : undefined,
        hardMaxPayloadKg: body.hardMaxPayloadKg !== undefined ? Number(body.hardMaxPayloadKg) : undefined,
        maxGrossWeightKg: body.maxGrossWeightKg !== undefined ? Number(body.maxGrossWeightKg) : undefined,
        fifoWeight: body.fifoWeight !== undefined ? Number(body.fifoWeight) : undefined,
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

      return NextResponse.json({
        success: true,
        ...predResult,
        message: `Generated ${predResult.plans.length} optimal 40ft loading plan(s) from unloaded warehouse stock.`,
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
