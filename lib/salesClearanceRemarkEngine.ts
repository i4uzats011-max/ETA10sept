import { evaluateItemCustomsRisk, resolveWarehouseGroup } from '@/lib/customsRulesEngine';
import { parseMetricNumber } from '@/lib/metricUtils';
import LoadingPlanModelState from '@/models/LoadingPlanModelState';
import { TradeNewsModel } from '@/lib/tradeNewsService';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import Shipment from '@/models/Shipment';
import Container from '@/models/Container';

export interface RemarkComputationContext {
  modelState?: any;
  tradeNews?: any[];
}

export interface ComputedClearanceRemark {
  remark: string;
  riskPct: number;
  riskLabel: 'Low' | 'Medium' | 'High' | 'Very High';
  bisRequired: boolean;
  referenceDate: string;
  dateSource: 'Loading Date' | 'Receipt Date' | 'Current Date';
}

function parseCleanIsoDate(raw?: string): string {
  const s = String(raw || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return '';
  if (s.startsWith('199') || s.startsWith('197')) return '';
  return s;
}

function getYearMonthCode(isoDate: string): number {
  if (!isoDate || isoDate.length < 7) {
    const now = new Date();
    return now.getFullYear() * 100 + (now.getMonth() + 1);
  }
  const y = parseInt(isoDate.slice(0, 4), 10);
  const m = parseInt(isoDate.slice(5, 7), 10);
  if (!y || !m) return new Date().getFullYear() * 100 + (new Date().getMonth() + 1);
  return y * 100 + m;
}

function getMonthNumber(isoDate: string): number {
  if (isoDate && isoDate.length >= 7) {
    const m = parseInt(isoDate.slice(5, 7), 10);
    if (m >= 1 && m <= 12) return m;
  }
  return new Date().getMonth() + 1;
}

/**
 * Generates a simple-English India-China customs clearance legal requirement & dynamic risk %
 * strictly aligned to the item's timeframe (Loading Date for loaded items, Receipt Date for warehouse stock),
 * historical BIS QCO/CRS rule timelines, ML clearance telemetry, and Trade News signals.
 */
export function buildSimpleEnglishClearanceRemark(
  doc: any,
  opts: {
    isLoaded: boolean;
    loadingDate?: string;
    receiptDate?: string;
    context?: RemarkComputationContext;
  }
): ComputedClearanceRemark {
  const cleanLoadingDate = parseCleanIsoDate(opts.loadingDate || doc.loadingDate || doc.startDate);
  const cleanReceiptDate = parseCleanIsoDate(opts.receiptDate || doc.date);
  const todayIso = new Date().toISOString().slice(0, 10);

  let referenceDate = todayIso;
  let dateSource: 'Loading Date' | 'Receipt Date' | 'Current Date' = 'Current Date';
  if (opts.isLoaded && cleanLoadingDate) {
    referenceDate = cleanLoadingDate;
    dateSource = 'Loading Date';
  } else if (cleanReceiptDate) {
    referenceDate = cleanReceiptDate;
    dateSource = 'Receipt Date';
  } else if (cleanLoadingDate) {
    referenceDate = cleanLoadingDate;
    dateSource = 'Loading Date';
  }

  const ym = getYearMonthCode(referenceDate);
  const monthNum = getMonthNumber(referenceDate);

  const evalRes = evaluateItemCustomsRisk({
    commodity: doc.commodity,
    english: doc.english,
    chinese: doc.chinese,
    notes: doc.notes,
    remarks: doc.remarks,
    packaging: doc.packaging,
    type: doc.type,
    isLabblerGoods: doc.isLabblerGoods,
    mainMarka: doc.mainMarka,
    subMarka: doc.subMarka,
    party: doc.party,
    warehouse: doc.warehouse,
    items: doc.items,
    goodsItems: doc.goodsItems,
    remainingQuantity: Number(doc.remainingQuantity ?? doc.quantity ?? 1),
    quantity: Number(doc.quantity ?? 1),
  });

  const whGroup = resolveWarehouseGroup(doc.warehouse || '');
  const chinaOriginText =
    whGroup.groupKey === 'YIWU_GROUP'
      ? 'China Port (Yiwu/Ningbo Mode 1039): Standard export check OK'
      : 'China Port (Guangzhou/Nansha): Standard export docs & VGM check';

  const upperTxt = `${doc.commodity || ''} ${doc.english || ''} ${evalRes.itemCategory || ''} ${doc.remarks || ''} ${doc.notes || ''}`.toUpperCase();

  // Base risk from item evaluation
  let riskScore = evalRes.riskScore;
  let bisRequired = false;
  let chinaPortRule = chinaOriginText;
  let indiaPortRule = '';
  let itemNewsCategoryHint = '';
  const riskReasons: string[] = [];

  if (/BATTERY|LITHIUM|JUMP STARTER|POWER BANK|SOLAR|CELL/.test(upperTxt) || evalRes.cargoType === 'battery') {
    itemNewsCategoryHint = 'BATTERY_POWER';
    bisRequired = true;
    chinaPortRule = 'China Port: Strict UN38.3 test, Dangerous Goods (DG) cert & charge <= 30% needed to board ship';
    if (ym >= 202208) {
      indiaPortRule = 'India Port (Nhava Sheva/Mundra): BIS IS-16046 battery safety & IMDG check required';
      riskScore = Math.max(riskScore, 84);
      riskReasons.push('Battery/lithium cargo faces strict China DG port & India BIS IS-16046 checks');
    } else {
      indiaPortRule = 'India Port: IMDG Dangerous Goods & UN38.3 safety declaration checked';
      riskScore = Math.max(riskScore, 74);
      riskReasons.push('Battery cargo needs China/India DG & UN38.3 safety inspection');
    }
  } else if (
    evalRes.cargoType === 'copy' ||
    /REPLICA|FIRST COPY|BRAND|LOGO|NIKE|ADIDAS|APPLE|SAMSUNG|GUCCI|ROLEX|SONY|JBL/.test(upperTxt)
  ) {
    bisRequired = false;
    chinaPortRule = 'China Port: Brand/IP export inspection (use unbranded packing or Brand auth letter)';
    indiaPortRule = 'India Port: No BIS needed, but strict Customs IPR brand check (risk of hold without auth letter)';
    riskScore = Math.max(riskScore, 80);
    riskReasons.push('Branded/logo item risks IPR check at both China export & India import ports');
  } else if (/TOY|DOLL|RATTLE|KIDS GAME|PLUSH/.test(upperTxt)) {
    itemNewsCategoryHint = 'TOYS_BIS';
    if (ym >= 202101) {
      bisRequired = true;
      chinaPortRule = whGroup.groupKey === 'YIWU_GROUP'
        ? 'China Port (Yiwu/Ningbo): HS & carton check OK (1039)'
        : 'China Port (GZ/Nansha): Standard export + HS check';
      indiaPortRule = 'India Port: Toys BIS certificate (IS-9873) & English MRP label mandatory (customs sample test possible)';
      riskScore = Math.max(riskScore, 72);
      riskReasons.push('Toys require mandatory India BIS IS-9873 & port lab sampling check');
    } else {
      bisRequired = false;
      indiaPortRule = 'India Port (Pre-2021 window): No Toys BIS order yet; standard Invoice & HS check applied';
      riskScore = Math.min(riskScore, 35);
      riskReasons.push('Pre-2021 window before Toys BIS rule took effect');
    }
  } else if (/SHOE|FOOTWEAR|SLIPPER|SANDAL|BOOT/.test(upperTxt)) {
    itemNewsCategoryHint = 'FOOTWEAR_BIS';
    if (ym >= 202408) {
      bisRequired = true;
      chinaPortRule = whGroup.groupKey === 'YIWU_GROUP'
        ? 'China Port (Yiwu/Ningbo): Export check OK (mixed consumer cargo)'
        : 'China Port (GZ/Nansha): General export & brand check';
      indiaPortRule = 'India Port: Strict Footwear BIS certificate (IS-17043) & proper box label mandatory';
      riskScore = Math.max(riskScore, 72);
      riskReasons.push('Strict Footwear BIS QCO (IS-17043) active at India port in this timeframe');
    } else if (ym >= 202307) {
      bisRequired = true;
      indiaPortRule = 'India Port: Footwear BIS phase-in window (2023-24) — ISI mark checked on main brands';
      riskScore = Math.max(riskScore, 58);
      riskReasons.push('Footwear BIS QCO phase-in period (2023-24)');
    } else {
      bisRequired = false;
      indiaPortRule = 'India Port (Pre-July 2023): Footwear BIS was not required then; standard Invoice & value check only';
      riskScore = Math.min(riskScore, 32);
      riskReasons.push('Pre-July 2023 window before Footwear BIS rule took effect');
    }
  } else if (/LED|SMPS|POWER SUPPLY|ADAPTER|CHARGER|REMOTE|BLUETOOTH|EARBUD|DRONE|WIRELESS|RF|CAMERA|PCB|CAPACITOR|TATTOO/.test(upperTxt)) {
    itemNewsCategoryHint = 'ELECTRONICS_BIS';
    bisRequired = true;
    chinaPortRule = 'China Port: Electronics export declaration & battery-free check';
    if (ym >= 202301) {
      indiaPortRule = 'India Port: BIS Electronics R-Number (IS 62368) required (+ WPC wireless paper if Bluetooth/WiFi)';
      riskScore = Math.max(riskScore, 62);
      riskReasons.push('Electronics/LED/Wireless item needs India BIS CRS R-Number & RMS check');
    } else {
      indiaPortRule = 'India Port: Standard BIS CRS electronics R-Number check needed with Invoice';
      riskScore = Math.max(riskScore, 52);
      riskReasons.push('Standard Electronics BIS CRS verification needed at India port');
    }
  } else if (/COSMETIC|PERFUME|CREAM|SERUM|CHEMICAL|LIQUID|INK|GLUE|POWDER/.test(upperTxt)) {
    itemNewsCategoryHint = 'CHEM_COSMETIC';
    bisRequired = false;
    chinaPortRule = 'China Port: Non-hazardous MSDS certificate required to allow vessel loading';
    if (ym >= 202012) {
      indiaPortRule = 'India Port: No BIS, but CDSCO cosmetic/chemical NOC required (lab test possible)';
      riskScore = Math.max(riskScore, 74);
      riskReasons.push('Liquid/cosmetic/chemical needs China MSDS & India CDSCO NOC/lab check');
    } else {
      indiaPortRule = 'India Port: MSDS safety sheet & customs check required';
      riskScore = Math.max(riskScore, 60);
      riskReasons.push('Chemical/cosmetic MSDS documentation required at both ports');
    }
  } else if (/ALUMINUM|STEEL|BEARING|VALVE|PIPE|AUTO|MOTORCYCLE|IGNITION|UTENSIL|KITCHEN/.test(upperTxt)) {
    itemNewsCategoryHint = 'HARDWARE_AUTO';
    chinaPortRule = 'China Port: Standard export + SOLAS heavy weight check';
    if (ym >= 202406) {
      bisRequired = true;
      indiaPortRule = 'India Port: Check BIS Steel/Metal QCO exemption or certificate + anti-dumping/weight check';
      riskScore = Math.max(riskScore, 42);
      riskReasons.push('Metal/auto item checked under 2024+ India BIS QCO & container weight rules');
    } else {
      bisRequired = false;
      indiaPortRule = 'India Port (Pre-mid-2024): BIS Metal QCO did not apply to most small lots — standard Invoice & weight check';
      riskScore = Math.min(riskScore, 28);
      riskReasons.push('Standard metal/hardware item with pre-QCO exemption');
    }
  } else if (evalRes.cargoType === 'custom') {
    bisRequired = false;
    chinaPortRule = whGroup.groupKey === 'YIWU_GROUP'
      ? 'China Port (Yiwu 1039): Multi-HSN declaration check'
      : 'China Port (GZ/Nansha): Pre-screen HS valuation';
    indiaPortRule = 'India Port: Customs RMS sensitive item — keep exact HS value & packing list accurate';
    riskScore = Math.max(riskScore, 66);
    riskReasons.push('Flagged as Customs RMS sensitive cargo at China/India ports');
  } else {
    bisRequired = false;
    indiaPortRule = 'India Port (Nhava Sheva/Mundra): No BIS required — easy Green Channel with Invoice, Packing List & Bill of Entry';
    riskScore = Math.min(riskScore, 24);
    riskReasons.push('Normal general goods with no BIS, Brand/IPR, or DG issues at China or India ports');
  }

  // Heavy cargo & labeller screening reasons
  const wtVal = parseMetricNumber(doc.weight);
  const volVal = parseMetricNumber(doc.volume);
  if (wtVal > 0 && volVal > 0 && wtVal / volVal > 260) {
    riskScore += 5;
    riskReasons.push(`Heavy cargo (${Math.round(wtVal / volVal)} kg/m³) adds +5% weight/VGM screening risk`);
  }
  if (doc.isLabblerGoods) {
    riskScore += 6;
    riskReasons.push('Labeller/branding note adds +6% customs inspection risk');
  }

  // Apply ML learned seasonal clearance pattern & category load rate adjustments
  const ms = opts.context?.modelState;
  if (ms) {
    const monthProf = ms.learnedConstraints?.monthlyClearanceProfiles?.[String(monthNum)];
    if (monthProf?.clearanceDifficulty === 'STRICT') {
      riskScore += 6;
      riskReasons.push(`${monthProf.monthLabel || 'Month'} strict clearance pattern adds +6%`);
    } else if (monthProf?.clearanceDifficulty === 'SMOOTH') {
      riskScore -= 4;
      riskReasons.push(`${monthProf.monthLabel || 'Month'} smooth clearance history reduces risk by -4%`);
    }
    const catStats = ms.featureWeights?.categoryLoadRates?.[evalRes.itemCategory];
    if (catStats && Number(catStats.sampleCount || 0) >= 3) {
      if (Number(catStats.loadRate || 0) < 0.55) {
        riskScore += 5;
        riskReasons.push('Historical category often split/deferred (+5%)');
      } else if (Number(catStats.loadRate || 0) >= 0.85 && !bisRequired) {
        riskScore -= 3;
        riskReasons.push('Strong past smooth clearance rate (-3%)');
      }
    }
  }

  // Apply Timeframe Trade News Signals (-35 days to +15 days around referenceDate, or latest news for current stock)
  const newsList = opts.context?.tradeNews || [];
  if (newsList.length > 0) {
    const refMs = new Date(referenceDate).getTime();
    const isRecentWindow = Date.now() - refMs <= 21 * 86400000;
    const windowNews = newsList.filter((n: any) => {
      const pubMs = new Date(n.publishedAt || n.createdAt || 0).getTime();
      if (isRecentWindow) return Date.now() - pubMs <= 45 * 86400000;
      return pubMs >= refMs - 35 * 86400000 && pubMs <= refMs + 15 * 86400000;
    });

    for (const art of windowNews) {
      const cats: string[] = Array.isArray(art.affectedCategories) ? art.affectedCategories : [];
      const titleDesc = `${art.title || ''} ${art.description || ''}`.toLowerCase();
      const catMatches = itemNewsCategoryHint && cats.includes(itemNewsCategoryHint);
      const generalCustomsMatch =
        (art.category === 'india_customs' || art.category === 'china_customs') &&
        (bisRequired || riskScore >= 45);
      if (!catMatches && !generalCustomsMatch) continue;

      if (/\b(relax|exempt|extend|extension|waive|ease|remove|smooth|green channel)\b/i.test(titleDesc)) {
        riskScore -= 6;
        riskReasons.push('Rule relaxation/extension news active in this timeframe (-6%)');
        break;
      } else if (/\b(strict|mandatory|qco|hold|sampling|scan|ban|crackdown|delay|backlog)\b/i.test(titleDesc)) {
        riskScore += 6;
        riskReasons.push('Strict customs/BIS news alert active in this timeframe (+6%)');
        break;
      }
    }
  }

  const finalRiskPct = Math.max(5, Math.min(95, Math.round(riskScore)));
  const riskLabel: 'Low' | 'Medium' | 'High' | 'Very High' =
    finalRiskPct >= 75 ? 'Very High' : finalRiskPct >= 55 ? 'High' : finalRiskPct >= 29 ? 'Medium' : 'Low';

  const statusTag = opts.isLoaded ? `Loaded ${referenceDate}` : `Stock ${referenceDate}`;
  const bisBadge = bisRequired ? 'BIS Required' : 'No BIS';
  const reasonText = riskReasons.join('; ');

  const remark = `Risk: ${finalRiskPct}% (${riskLabel}) | Reason: ${reasonText} | ${statusTag} | ${bisBadge} | ${chinaPortRule} | ${indiaPortRule}`;

  return {
    remark,
    riskPct: finalRiskPct,
    riskLabel,
    bisRequired,
    referenceDate,
    dateSource,
  };
}

export async function loadRemarkComputationContext(): Promise<RemarkComputationContext> {
  const [modelState, tradeNews] = await Promise.all([
    LoadingPlanModelState.findOne({ modelKey: 'primary_loading_plan_model' }).lean().catch(() => null),
    TradeNewsModel.find({}).sort({ publishedAt: -1 }).limit(120).lean().catch(() => []),
  ]);
  return { modelState, tradeNews };
}

/**
 * Populates or refreshes timeframe-aware clearance remarks across ALL WarehouseReceipts (using Receipt Date)
 * and ALL Shipments (using Loading Date), skipping manually customized non-auto Sales Head notes unless forceAll=true.
 */
export async function backfillAllSalesClearanceRemarks(options?: {
  forceAll?: boolean;
  receiptFilter?: Record<string, any>;
  shipmentFilter?: Record<string, any>;
}): Promise<{
  warehouseUpdated: number;
  shipmentUpdated: number;
  totalProcessed: number;
}> {
  const context = await loadRemarkComputationContext();
  const forceAll = Boolean(options?.forceAll);

  // Build container loadingDate lookup for shipments
  const containers = await Container.find({}).select('container loadingDate startDate').lean();
  const contLoadingDateMap = new Map<string, string>();
  for (const c of containers as any[]) {
    const k = String(c.container || '').trim().toUpperCase();
    const ld = parseCleanIsoDate(c.loadingDate || c.startDate);
    if (k && ld) contLoadingDateMap.set(k, ld);
  }

  // 1. Update WarehouseReceipts (Unloaded / Inventory items -> Receipt Date)
  const whQuery: Record<string, any> = options?.receiptFilter ? { ...options.receiptFilter } : {};
  const whDocs = await WarehouseReceipt.find(whQuery)
    .select(
      '_id receipt warehouse date commodity english chinese notes remarks isLabblerGoods mainMarka subMarka party items goodsItems quantity remainingQuantity weight volume type salesRemarks salesRemarksUpdatedBy salesRemarksLockedBySalesHead'
    )
    .lean();

  const whOps: any[] = [];
  const now = new Date();
  for (const doc of whDocs as any[]) {
    // STRICT LOCK: Once Sales Head manually edits a remark, ML / Auto-fill MUST NEVER overwrite it
    const isManualLocked =
      Boolean(doc.salesRemarksLockedBySalesHead) ||
      (doc.salesRemarks &&
        String(doc.salesRemarks).trim().length > 0 &&
        doc.salesRemarksUpdatedBy &&
        doc.salesRemarksUpdatedBy !== 'auto_ml_customs' &&
        !String(doc.salesRemarks).startsWith('Risk:'));
    if (isManualLocked) continue;
    if (!forceAll && doc.salesRemarks && String(doc.salesRemarks).trim().length > 0 && doc.salesRemarksUpdatedBy !== 'auto_ml_customs') {
      continue;
    }

    const comp = buildSimpleEnglishClearanceRemark(doc, {
      isLoaded: false,
      receiptDate: doc.date,
      context,
    });
    if (doc.salesRemarks === comp.remark) continue;

    whOps.push({
      updateOne: {
        filter: { _id: doc._id },
        update: {
          $set: {
            salesRemarks: comp.remark,
            salesRemarksUpdatedAt: now,
            salesRemarksUpdatedBy: 'auto_ml_customs',
            clearanceRiskPct: comp.riskPct,
          },
        },
      },
    });
  }

  let warehouseUpdated = 0;
  for (let i = 0; i < whOps.length; i += 500) {
    const res = await WarehouseReceipt.bulkWrite(whOps.slice(i, i + 500));
    warehouseUpdated += res.modifiedCount || whOps.slice(i, i + 500).length;
  }

  // 2. Update Shipments (Loaded items -> Loading Date from Shipment or Container)
  const shQuery: Record<string, any> = options?.shipmentFilter ? { ...options.shipmentFilter } : {};
  const shDocs = await Shipment.find(shQuery)
    .select(
      '_id receipt container warehouse date loadingDate startDate commodity english chinese notes remarks isLabblerGoods mainMarka subMarka party goodsItems quantity weight volume type salesRemarks salesRemarksUpdatedBy salesRemarksLockedBySalesHead'
    )
    .lean();

  const shOps: any[] = [];
  for (const s of shDocs as any[]) {
    // STRICT LOCK: Once Sales Head manually edits a remark, ML / Auto-fill MUST NEVER overwrite it
    const isManualLocked =
      Boolean(s.salesRemarksLockedBySalesHead) ||
      (s.salesRemarks &&
        String(s.salesRemarks).trim().length > 0 &&
        s.salesRemarksUpdatedBy &&
        s.salesRemarksUpdatedBy !== 'auto_ml_customs' &&
        !String(s.salesRemarks).startsWith('Risk:'));
    if (isManualLocked) continue;
    if (!forceAll && s.salesRemarks && String(s.salesRemarks).trim().length > 0 && s.salesRemarksUpdatedBy !== 'auto_ml_customs') {
      continue;
    }

    const cKey = String(s.container || '').trim().toUpperCase();
    const resolvedLoadingDate = parseCleanIsoDate(s.loadingDate || s.startDate) || contLoadingDateMap.get(cKey) || '';

    const comp = buildSimpleEnglishClearanceRemark(s, {
      isLoaded: true,
      loadingDate: resolvedLoadingDate,
      receiptDate: s.date,
      context,
    });
    if (s.salesRemarks === comp.remark) continue;

    shOps.push({
      updateOne: {
        filter: { _id: s._id },
        update: {
          $set: {
            salesRemarks: comp.remark,
            salesRemarksUpdatedAt: now,
            salesRemarksUpdatedBy: 'auto_ml_customs',
            clearanceRiskPct: comp.riskPct,
          },
        },
      },
    });
  }

  let shipmentUpdated = 0;
  for (let i = 0; i < shOps.length; i += 500) {
    const res = await Shipment.bulkWrite(shOps.slice(i, i + 500));
    shipmentUpdated += res.modifiedCount || shOps.slice(i, i + 500).length;
  }

  return {
    warehouseUpdated,
    shipmentUpdated,
    totalProcessed: whDocs.length + shDocs.length,
  };
}

export interface ParsedSalesHeadSignal {
  hasExplicitSignal: boolean;
  explicitRiskPct?: number;
  loadBias: number; // -0.9 .. +0.6
  categoryRiskShift: number; // -15 .. +15
  priorityHold: boolean;
  priorityLoad: boolean;
  summaryTag: string;
}

/**
 * Extracts ML risk & priority signals from manual remarks entered by the Sales Head.
 */
export function parseSalesHeadRemarkSignals(rawRemark?: string): ParsedSalesHeadSignal {
  const txt = String(rawRemark || '').trim();
  if (!txt) {
    return {
      hasExplicitSignal: false,
      loadBias: 0,
      categoryRiskShift: 0,
      priorityHold: false,
      priorityLoad: false,
      summaryTag: 'none',
    };
  }
  const lower = txt.toLowerCase();

  let explicitRiskPct: number | undefined;
  const riskMatch = /(?:risk|clearance\s*risk)[^\d]{0,12}(\d{1,2})\s*%?/i.exec(txt) || /(\d{1,2})\s*%\s*risk/i.exec(txt);
  if (riskMatch) {
    const val = parseInt(riskMatch[1], 10);
    if (!isNaN(val) && val >= 1 && val <= 99) explicitRiskPct = val;
  }

  let loadBias = 0;
  let categoryRiskShift = 0;
  let priorityHold = false;
  let priorityLoad = false;
  const tags: string[] = [];

  if (/\b(hold|wait|stop|do not load|don't load|defer|skip|cancel|pending bis|no bis doc|missing doc|issue)\b/i.test(lower)) {
    loadBias -= 0.75;
    categoryRiskShift += 10;
    priorityHold = true;
    if (explicitRiskPct === undefined) explicitRiskPct = 82;
    tags.push('hold_or_missing_docs');
  } else if (/\b(high risk|very risky|strict bis|customs check|lab test|brand issue|ipr|copy)\b/i.test(lower)) {
    loadBias -= 0.35;
    categoryRiskShift += 8;
    if (explicitRiskPct === undefined) explicitRiskPct = 76;
    tags.push('elevated_customs_risk');
  }

  if (/\b(urgent|priority|load first|load asap|fast|dispatch asap|ready to load|top priority)\b/i.test(lower)) {
    loadBias += 0.55;
    priorityLoad = true;
    tags.push('priority_load');
  }
  if (/\b(no bis|bis not required|bis exempt|exempted|safe|low risk|ok to load|clear|approved|green channel|normal cargo)\b/i.test(lower)) {
    loadBias += 0.30;
    categoryRiskShift -= 8;
    if (explicitRiskPct === undefined && !priorityHold) explicitRiskPct = 20;
    tags.push('safe_or_bis_exempt');
  }

  return {
    hasExplicitSignal: Boolean(explicitRiskPct !== undefined || tags.length > 0),
    explicitRiskPct,
    loadBias: Math.max(-0.9, Math.min(0.6, Math.round(loadBias * 100) / 100)),
    categoryRiskShift,
    priorityHold,
    priorityLoad,
    summaryTag: tags.join(',') || 'custom_note',
  };
}

/**
 * Feeds Sales Head manual updates from the Remarks column directly into ML LoadingPlanModelState
 * so future predictions adapt risk scores and loading priority automatically.
 */
export async function recordSalesHeadRemarkMlFeedback(entries: Array<{
  receipt: string;
  warehouse?: string;
  commodity?: string;
  english?: string;
  salesRemarks: string;
  updatedBy?: string;
}>): Promise<{ updatedSignals: number }> {
  if (!Array.isArray(entries) || entries.length === 0) return { updatedSignals: 0 };

  const msDoc: any = await LoadingPlanModelState.findOne({ modelKey: 'primary_loading_plan_model' });
  if (!msDoc) return { updatedSignals: 0 };

  const cal: any = msDoc.feedbackCalibration || (msDoc.feedbackCalibration = {});
  const itemLoadBias: Record<string, number> = cal.itemLoadBias || (cal.itemLoadBias = {});
  const catBias: Record<string, number> = cal.categoryLoadBias || (cal.categoryLoadBias = {});
  const shRiskOverrides: Record<string, number> = cal.salesHeadRiskOverrides || (cal.salesHeadRiskOverrides = {});
  const shCatRiskShift: Record<string, number> = cal.salesHeadCategoryRiskShift || (cal.salesHeadCategoryRiskShift = {});

  let updatedSignals = 0;
  for (const e of entries) {
    if (!e.receipt || !e.salesRemarks) continue;
    if (e.updatedBy === 'auto_ml_customs') continue;

    const sig = parseSalesHeadRemarkSignals(e.salesRemarks);
    const evalRes = evaluateItemCustomsRisk({
      commodity: e.commodity || e.english || '',
      english: e.english || e.commodity || '',
      warehouse: e.warehouse || '',
    });

    const recKey = String(e.receipt).trim().toUpperCase();
    const whGroup = resolveWarehouseGroup(e.warehouse || '').groupKey;
    const itemKey = `${whGroup}::${recKey}`;

    if (sig.hasExplicitSignal) {
      itemLoadBias[itemKey] = sig.loadBias;
      itemLoadBias[recKey] = sig.loadBias;
      if (sig.explicitRiskPct !== undefined) {
        shRiskOverrides[recKey] = sig.explicitRiskPct;
      }
      if (sig.categoryRiskShift !== 0) {
        const prevShift = Number(shCatRiskShift[evalRes.itemCategory] || 0);
        shCatRiskShift[evalRes.itemCategory] = Math.max(-20, Math.min(20, prevShift * 0.7 + sig.categoryRiskShift * 0.3));
        const prevCatBias = Number(catBias[evalRes.itemCategory] || 0);
        catBias[evalRes.itemCategory] = Math.max(-0.5, Math.min(0.5, Math.round((prevCatBias * 0.8 + sig.loadBias * 0.2) * 1000) / 1000));
      }
      updatedSignals++;
    }
  }

  if (updatedSignals > 0) {
    cal.lastSalesHeadRemarkSyncAt = new Date();
    msDoc.markModified('feedbackCalibration');
    await msDoc.save();
  }
  return { updatedSignals };
}

