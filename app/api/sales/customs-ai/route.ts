import { NextRequest, NextResponse } from 'next/server';
import { connectToDatabase } from '@/lib/mongodb';
import { isSalesPersonOrHeadAuthenticated, isAdminAuthenticated } from '@/lib/auth';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import Shipment from '@/models/Shipment';
import LoadingPlanModelState from '@/models/LoadingPlanModelState';
import { inferHsnByItemName, getHsnTaxProfile, MASTER_HSN_CATALOG } from '@/lib/hsnCatalog';
import { evaluateItemCustomsRisk } from '@/lib/customsRulesEngine';
import {
  buildSimpleEnglishClearanceRemark,
  loadRemarkComputationContext,
} from '@/lib/salesClearanceRemarkEngine';
import { MlMetaOrchestratorState } from '@/lib/mlMetaOrchestrator';
import { executeDualAiCompletion } from '@/lib/dualAiService';
import ApiUsageLog from '@/models/ApiUsageLog';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

function parseNumericRate(rawRate?: string): { value: number; unit: string; raw: string } | null {
  const s = String(rawRate || '').trim();
  if (!s) return null;
  const match = s.match(/(\d+(?:\.\d+)?)/);
  if (!match) return null;
  const val = parseFloat(match[1]);
  if (!Number.isFinite(val) || val <= 0 || val > 500000) return null;
  const lower = s.toLowerCase();
  const unit = /kg/.test(lower)
    ? 'KG'
    : /cbm|m3/.test(lower)
    ? 'CBM'
    : /ctn|carton|box/.test(lower)
    ? 'CTN'
    : /pc|pcs|piece/.test(lower)
    ? 'PCS'
    : 'UNIT';
  return { value: val, unit, raw: s };
}

export async function POST(req: NextRequest) {
  const isAuthorized = isSalesPersonOrHeadAuthenticated(req) || isAdminAuthenticated(req);
  if (!isAuthorized) {
    return NextResponse.json({ error: 'Unauthorized. Sales Head or Admin access required.' }, { status: 401 });
  }

  const startedAt = Date.now();
  try {
    const body = await req.json();
    const rawQuery = String(body?.query || body?.itemName || '').trim();
    const explicitItem = String(body?.itemName || '').trim();
    const explicitHsn = String(body?.hsnCode || '').replace(/\D/g, '').slice(0, 8);
    const referenceDate = String(body?.referenceDate || '').trim();
    const warehouseHint = String(body?.warehouse || 'RS-21').trim();

    if (!rawQuery && !explicitHsn) {
      return NextResponse.json(
        { error: 'Please enter an Item Name, HS Code, or Customs/Rate question.' },
        { status: 400 }
      );
    }

    await connectToDatabase();

    // 1. Identify HS Code & Commodity description via HS Catalog + Regex/Token Similarity
    const searchSubject = explicitItem || rawQuery;
    let hsnMatch = explicitHsn
      ? MASTER_HSN_CATALOG.find((h) => h.hsnCode.startsWith(explicitHsn)) || null
      : null;
    if (!hsnMatch) {
      hsnMatch = inferHsnByItemName(searchSubject);
    }
    const effectiveHsn = explicitHsn || hsnMatch?.hsnCode || '9997';
    const effectiveGst = hsnMatch?.gstRate ?? 18;

    // 2. Load Remark Computation Context & Master ML Meta-Orchestrator Hub in parallel
    const [context, metaHub] = await Promise.all([
      loadRemarkComputationContext(),
      MlMetaOrchestratorState.findOne({ hubKey: 'master_ml_orchestrator_v1' }).lean().catch(() => null),
    ]);

    const syntheticItemName = [searchSubject, hsnMatch?.itemName || ''].filter(Boolean).join(' ');
    const customsEval = evaluateItemCustomsRisk({
      english: syntheticItemName,
      commodity: syntheticItemName,
      hsnCode: effectiveHsn,
      warehouse: warehouseHint,
      quantity: 50,
    } as any);

    const clearanceEval = buildSimpleEnglishClearanceRemark(
      {
        english: syntheticItemName,
        commodity: syntheticItemName,
        hsnCode: effectiveHsn,
        warehouse: warehouseHint,
        date: referenceDate || new Date().toISOString().slice(0, 10),
        loadingDate: referenceDate || '',
        weight: body?.weightKg || '',
        volume: body?.volumeCbm || '',
        quantity: 50,
      },
      {
        isLoaded: Boolean(referenceDate),
        loadingDate: referenceDate || undefined,
        forceTodayWarehouseEvaluation: !referenceDate,
        context,
      }
    );

    // 3. Query Historical Sales Head Rates for same/similar commodities or HS chapters
    const stopWords = new Set(['rate', 'price', 'customs', 'tax', 'india', 'china', 'export', 'import', 'hsn', 'code', 'bis', 'risk', 'check', 'what', 'for', 'the', 'and', 'with']);
    const tokens = searchSubject
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 3 && !stopWords.has(t))
      .slice(0, 4);

    const rateRegex = tokens.length > 0
      ? new RegExp(tokens.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'i')
      : null;

    const [whRates, shRates, lpState] = await Promise.all([
      rateRegex
        ? WarehouseReceipt.find({
            salesRate: { $nin: ['', null] },
            $or: [{ english: rateRegex }, { commodity: rateRegex }],
          })
            .select('receipt english commodity party mainMarka salesRate warehouse date')
            .sort({ uploadedAt: -1 })
            .limit(40)
            .lean()
        : Promise.resolve([]),
      rateRegex
        ? Shipment.find({
            rate: { $nin: ['', null] },
            $or: [{ english: rateRegex }, { commodity: rateRegex }],
          })
            .select('receipt english commodity party mainMarka rate container loadingDate date')
            .sort({ uploadedAt: -1 })
            .limit(40)
            .lean()
        : Promise.resolve([]),
      LoadingPlanModelState.findOne({ modelKey: 'primary_loading_plan_model' })
        .select('featureWeights.hsChapterPriceStats featureWeights.hsChapterRiskRates')
        .lean()
        .catch(() => null),
    ]);

    const quotedSamples: Array<{
      source: 'Warehouse' | 'Container';
      receipt: string;
      party: string;
      marka: string;
      commodity: string;
      rateRaw: string;
      rateNum: number;
      unit: string;
      date: string;
    }> = [];

    for (const w of whRates as any[]) {
      const parsed = parseNumericRate(w.salesRate);
      if (!parsed) continue;
      quotedSamples.push({
        source: 'Warehouse',
        receipt: w.receipt || '',
        party: w.party || 'General Party',
        marka: w.mainMarka || '—',
        commodity: w.english || w.commodity || '',
        rateRaw: parsed.raw,
        rateNum: parsed.value,
        unit: parsed.unit,
        date: w.date || '',
      });
    }
    for (const s of shRates as any[]) {
      const parsed = parseNumericRate(s.rate);
      if (!parsed) continue;
      quotedSamples.push({
        source: 'Container',
        receipt: s.receipt || '',
        party: s.party || 'General Party',
        marka: s.mainMarka || '—',
        commodity: s.english || s.commodity || '',
        rateRaw: parsed.raw,
        rateNum: parsed.value,
        unit: parsed.unit,
        date: s.loadingDate || s.date || '',
      });
    }

    // Group dominant unit & compute historical min/median/max + Risk-Adjusted Buffer Margin
    const hsCh = effectiveHsn.slice(0, 2);
    const hsChapterStats: any = (lpState as any)?.featureWeights?.hsChapterPriceStats?.[hsCh] || null;

    const sortedNums = quotedSamples.map((q) => q.rateNum).sort((a, b) => a - b);
    const histMin = sortedNums.length ? sortedNums[0] : hsChapterStats?.min || null;
    const histMedian = sortedNums.length
      ? sortedNums[Math.floor(sortedNums.length / 2)]
      : hsChapterStats?.median || null;
    const histMax = sortedNums.length ? sortedNums[sortedNums.length - 1] : hsChapterStats?.max || null;
    const dominantUnit = quotedSamples[0]?.unit || 'KG';

    // Risk-Based Buffering Formula (Regularized by Risk % + Export Tax + Movement Status):
    // - Low Risk (<= 22%): +3% to +5% buffer
    // - Medium Risk (23-54%): +7% to +10% buffer
    // - High Risk / BIS / China Export Tax (55-74%): +12% to +16% buffer
    // - Very High / Hold Risk (>= 75%): +18% to +22% buffer
    const riskPct = clearanceEval.riskPct;
    let bufferPct = 4;
    if (riskPct >= 75) bufferPct = 20;
    else if (riskPct >= 55) bufferPct = 14;
    else if (riskPct >= 30) bufferPct = 8;
    if (clearanceEval.chinaExportTaxFlag) bufferPct = Math.min(25, bufferPct + 4);

    const suggestedSafeRate = histMedian !== null ? Number((histMedian * (1 + bufferPct / 100)).toFixed(2)) : null;
    const suggestedBufferOnly = histMedian !== null ? Number((histMedian * (bufferPct / 100)).toFixed(2)) : null;

    const taxProfile = getHsnTaxProfile(effectiveHsn, syntheticItemName);

    const structuredBrief = {
      itemQuery: searchSubject,
      hsnCode: effectiveHsn,
      gstRate: effectiveGst,
      hsnDescription: hsnMatch?.description || customsEval.itemUse,
      indiaImportTax: taxProfile.indiaImportTax,
      chinaExportTax: taxProfile.chinaExportTax,
      taxVector: taxProfile.taxVector,
      riskPct: clearanceEval.riskPct,
      riskLabel: clearanceEval.riskLabel,
      riskBreakdown: clearanceEval.details.riskBreakdown,
      bisRequired: clearanceEval.bisRequired,
      bisStandard: clearanceEval.details.bisStandard,
      bisFrom: clearanceEval.details.bisFrom,
      bisUntil: clearanceEval.details.bisUntil,
      chinaExportTaxFlag: clearanceEval.chinaExportTaxFlag,
      chinaExportTaxSince: clearanceEval.details.chinaExportTaxSince || '',
      chinaExportTaxNotice: clearanceEval.details.chinaExportTaxNotice || '',
      chinaExportTaxReason: clearanceEval.chinaExportTaxReason || '',
      chinaExportTaxSearchUrl: clearanceEval.details.chinaExportTaxSearchUrl || '',
      movementStatus: clearanceEval.movementStatus,
      movementReason: clearanceEval.details.movementReason,
      indiaRule: clearanceEval.details.indiaRule,
      chinaRule: clearanceEval.details.chinaRule,
      complianceTags: clearanceEval.details.complianceTags,
      containerSplitRule: customsEval.requiresPartialLoad
        ? `Partial Load Recommended: Max ${Math.round(customsEval.recommendedMaxFractionPerContainer * 100)}% per container (max ${customsEval.maxSingleItemCbmInContainer} CBM) to prevent customs hold.`
        : 'Full Container Loading Safe (100% quantity allowed in one container).',
      pricingAdvisor: {
        matchedQuotesCount: quotedSamples.length,
        usedFallbackHsChapter: sortedNums.length === 0 && Boolean(hsChapterStats),
        dominantUnit,
        historicalMin: histMin,
        historicalMedian: histMedian,
        historicalMax: histMax,
        recommendedBufferPct: bufferPct,
        suggestedBufferValue: suggestedBufferOnly,
        suggestedSafeRate,
        recentQuotes: quotedSamples.slice(0, 8),
      },
      metaOrchestratorInfo: {
        modelsSynced: Array.isArray((metaHub as any)?.registeredModels) ? (metaHub as any).registeredModels.length : 5,
        lastSyncAt: (metaHub as any)?.lastNightlySyncAt || null,
      },
    };

    // 4. Synthesize natural, actionable response via Dual AI (strictly grounded on structuredBrief)
    const deterministicAnswer = [
      `**1. Item & HS Code:** ${searchSubject} — HSN \`${effectiveHsn}\` (India GST: ${effectiveGst}%)`,
      `**2. Import & Export Tax Rates:** ${taxProfile.indiaImportTax.summaryLine} | ${taxProfile.chinaExportTax.summaryLine}`,
      `**3. Risk Score (${riskPct}% — ${clearanceEval.riskLabel}):** ${clearanceEval.details.simpleSummaryLine}`,
      `**3. India Customs Law & BIS:** ${clearanceEval.bisRequired ? `BIS Required since ${clearanceEval.details.bisFrom} (${clearanceEval.details.bisStandard})` : `No BIS Mandatory (${clearanceEval.details.bisStandard})`} • ${clearanceEval.details.indiaRule}`,
      `**4. China Customs & Export Tax:** ${clearanceEval.chinaExportTaxFlag ? `⚠️ CHINA EXPORT TAX ACTIVE since ${clearanceEval.details.chinaExportTaxSince || '2024-12-01'} (${clearanceEval.details.chinaExportTaxNotice}): ${clearanceEval.chinaExportTaxReason}` : 'No active China Export Tax / VAT cut flagged'} • ${clearanceEval.details.chinaRule}`,
      `**5. Risk Management & Container Rule:** ${clearanceEval.movementStatus} — ${structuredBrief.containerSplitRule}`,
      `**7. Sales Head Rate & Buffer Suggestion:** ${
        histMedian !== null
          ? `Historical rates range ${histMin}–${histMax}/${dominantUnit} (Median ${histMedian}/${dominantUnit} across ${quotedSamples.length} records). With ${riskPct}% risk${clearanceEval.chinaExportTaxFlag ? ' + Export Tax risk' : ''}, keep a **+${bufferPct}% buffer (+${suggestedBufferOnly})** -> **Recommended Rate: ${suggestedSafeRate}/${dominantUnit}**.`
          : `No direct historical rate quotes found yet for "${searchSubject}". Given ${riskPct}% risk, add a **+${bufferPct}% risk buffer margin** on your standard base rate.`
      }`,
    ].join('\n');

    let aiResponse = deterministicAnswer;
    let aiProvider = 'customs_ml_engine';

    try {
      const promptRes = await Promise.race([
        executeDualAiCompletion({
          systemPrompt: `You are the EXCLUSIVE Sales Head Customs Law, Export Tax & Rate/Buffer AI Advisor for India-China cargo logistics.
Rules:
1. Write in clear, simple English (easy for logistics/sales teams to read fast).
2. Cite ONLY the factual structured data given to you below — NEVER invent BIS dates, export tax percentages, or fake historical quotes.
3. Cover all 6 sections concisely:
   (a) HS Code & GST Rate
   (b) Risk % Calculation & Plain-English Reason
   (c) Indian Customs Law & Exact BIS Effective Date (or No BIS confirmed)
   (d) Chinese Customs Law (GACC Mode 1039/0110) & China Export Tax Status + Effective Date
   (e) Container Loading Risk Management (split % / hold / safe)
   (f) Sales Head Rate History (whom & what rate was quoted) + Recommended Safe Rate with Buffer Margin %.`,
          userPrompt: `User Question: ${rawQuery}\n\nVerified ML & DB Context:\n${JSON.stringify(structuredBrief, null, 2)}`,
          temperature: 0.15,
          maxTokens: 900,
          actionContext: 'sales_head_customs_advisor',
        }),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), 9000)),
      ]);
      if (promptRes && promptRes.text) {
        aiResponse = promptRes.text.trim();
        aiProvider = promptRes.provider || 'dual_ai';
      }
    } catch {
      // keep clean deterministicAnswer
    }

    await ApiUsageLog.create({
      apiName: 'sales_head_customs_ai',
      action: 'customs_rate_query',
      endpoint: '/api/sales/customs-ai',
      model: aiProvider,
      status: 'success',
      itemCount: quotedSamples.length,
      latencyMs: Date.now() - startedAt,
      metadata: { hsnCode: effectiveHsn, riskPct, chinaExportTaxFlag: clearanceEval.chinaExportTaxFlag },
    }).catch(() => {});

    return NextResponse.json({
      success: true,
      answer: aiResponse,
      aiProvider,
      structured: structuredBrief,
      latencyMs: Date.now() - startedAt,
    });
  } catch (err: any) {
    console.error('[Sales Customs AI Error]:', err);
    return NextResponse.json({ error: err?.message || 'Customs AI query failed' }, { status: 500 });
  }
}
