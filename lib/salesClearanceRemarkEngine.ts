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

export type MovementClearanceStatus = 'Movement Allowed' | 'Movement Restricted' | 'Movement Not Allowed';
export type CargoLocationStatus = 'Goods Delivered' | 'In Container (Not Delivered)' | 'In Warehouse';

export interface ComputedClearanceRemark {
  remark: string;
  riskPct: number;
  riskLabel: 'Low' | 'Medium' | 'High' | 'Very High';
  bisRequired: boolean;
  bisTag: 'BIS Required' | 'No BIS';
  movementStatus: MovementClearanceStatus;
  cargoLocationStatus: CargoLocationStatus;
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
    containerName?: string;
    containerStatus?: string;
    isDelivered?: boolean;
    deliveryDate?: string;
    eta?: string;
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

  // Weighted Point-by-Point factors (sorted highest weight -> lowest weight at #1, #2, #3, #4...)
  let riskScore = evalRes.riskScore;
  let bisRequired = false;
  let itemNewsCategoryHint = '';
  const weightedPoints: Array<{ weight: number; text: string }> = [];

  if (/BATTERY|LITHIUM|JUMP STARTER|POWER BANK|SOLAR|CELL/.test(upperTxt) || evalRes.cargoType === 'battery') {
    itemNewsCategoryHint = 'BATTERY_POWER';
    bisRequired = true;
    if (ym >= 202208) {
      riskScore = Math.max(riskScore, 84);
      weightedPoints.push({
        weight: 95,
        text: 'BIS & DG Required (India Port): BIS IS-16046 battery safety & IMDG declaration mandatory — Reason: Battery/lithium carries 84%+ port fire/inspection risk',
      });
    } else {
      riskScore = Math.max(riskScore, 74);
      weightedPoints.push({
        weight: 90,
        text: 'DG & UN38.3 Required (Pre-late-2022 rule): Battery needs IMDG & UN38.3 test — Reason: Lithium DG screening at port',
      });
    }
    weightedPoints.push({
      weight: 85,
      text: 'China Port Export Rule: UN38.3 test, DG Certificate & charge <= 30% required before vessel loading',
    });
  } else if (
    evalRes.cargoType === 'copy' ||
    /REPLICA|FIRST COPY|BRAND|LOGO|NIKE|ADIDAS|APPLE|SAMSUNG|GUCCI|ROLEX|SONY|JBL/.test(upperTxt)
  ) {
    bisRequired = false;
    riskScore = Math.max(riskScore, 80);
    weightedPoints.push({
      weight: 92,
      text: 'Brand / IPR Customs Rule (India Port): No BIS needed, but strict IPR brand check — Reason: High hold risk without Brand authorization or unbranded packing',
    });
    weightedPoints.push({
      weight: 82,
      text: 'China Port Export Rule: Brand/IP export inspection — use plain cartons or official brand letter',
    });
  } else if (/TOY|DOLL|RATTLE|KIDS GAME|PLUSH/.test(upperTxt)) {
    itemNewsCategoryHint = 'TOYS_BIS';
    if (ym >= 202101) {
      bisRequired = true;
      riskScore = Math.max(riskScore, 72);
      weightedPoints.push({
        weight: 90,
        text: 'BIS Required (India Port): Toys BIS certificate (IS-9873) & English MRP label mandatory — Reason: Customs lab sample testing applies to toys',
      });
    } else {
      bisRequired = false;
      riskScore = Math.min(riskScore, 35);
      weightedPoints.push({
        weight: 60,
        text: 'No BIS Required (Pre-2021 window): Before Toys BIS IS-9873 order — Reason: Standard Invoice & HS check only',
      });
    }
    weightedPoints.push({
      weight: 45,
      text: whGroup.groupKey === 'YIWU_GROUP'
        ? 'China Port Export (Yiwu 1039): Mixed consumer HS & carton count check OK'
        : 'China Port Export (GZ/Nansha): Standard export customs & HS declaration',
    });
  } else if (/SHOE|FOOTWEAR|SLIPPER|SANDAL|BOOT/.test(upperTxt)) {
    itemNewsCategoryHint = 'FOOTWEAR_BIS';
    if (ym >= 202408) {
      bisRequired = true;
      riskScore = Math.max(riskScore, 72);
      weightedPoints.push({
        weight: 90,
        text: 'BIS Required (India Port): Footwear BIS certificate (IS-17043) & proper box label mandatory — Reason: Strict active Footwear QCO check',
      });
    } else if (ym >= 202307) {
      bisRequired = true;
      riskScore = Math.max(riskScore, 58);
      weightedPoints.push({
        weight: 78,
        text: 'BIS Phase-In (2023-24 India Port): Footwear BIS IS mark checked on main lots — Reason: Phased QCO rollout',
      });
    } else {
      bisRequired = false;
      riskScore = Math.min(riskScore, 32);
      weightedPoints.push({
        weight: 55,
        text: 'No BIS Required (Pre-Jul 2023): Footwear BIS was not required in that timeframe — Reason: Standard Invoice & valuation check only',
      });
    }
    weightedPoints.push({
      weight: 42,
      text: whGroup.groupKey === 'YIWU_GROUP'
        ? 'China Port Export (Yiwu 1039): Export check OK for mixed footwear lots'
        : 'China Port Export (GZ/Nansha): Standard export docs & brand check',
    });
  } else if (/LED|SMPS|POWER SUPPLY|ADAPTER|CHARGER|REMOTE|BLUETOOTH|EARBUD|DRONE|WIRELESS|RF|CAMERA|PCB|CAPACITOR|TATTOO/.test(upperTxt)) {
    itemNewsCategoryHint = 'ELECTRONICS_BIS';
    bisRequired = true;
    if (ym >= 202301) {
      riskScore = Math.max(riskScore, 62);
      weightedPoints.push({
        weight: 86,
        text: 'BIS Required (India Port): Electronics BIS R-Number (IS 62368) mandatory + WPC wireless check if Bluetooth/WiFi — Reason: RMS electronics verification',
      });
    } else {
      riskScore = Math.max(riskScore, 52);
      weightedPoints.push({
        weight: 76,
        text: 'BIS Required (India Port): Standard BIS CRS Electronics R-Number needed — Reason: Electronics clearance screening',
      });
    }
    weightedPoints.push({
      weight: 52,
      text: 'China Port Export Rule: Electronics export declaration & battery-free verification',
    });
  } else if (/COSMETIC|PERFUME|CREAM|SERUM|CHEMICAL|LIQUID|INK|GLUE|POWDER/.test(upperTxt)) {
    itemNewsCategoryHint = 'CHEM_COSMETIC';
    bisRequired = false;
    if (ym >= 202012) {
      riskScore = Math.max(riskScore, 74);
      weightedPoints.push({
        weight: 88,
        text: 'CDSCO NOC Required (India Port): No BIS needed, but CDSCO cosmetic/chemical NOC required — Reason: Customs lab testing applies to liquids/chemicals',
      });
    } else {
      riskScore = Math.max(riskScore, 60);
      weightedPoints.push({
        weight: 76,
        text: 'MSDS & Customs Test (India Port): Chemical/cosmetic safety sheet needed — Reason: Customs sampling check',
      });
    }
    weightedPoints.push({
      weight: 70,
      text: 'China Port Export Rule: Non-hazardous MSDS certificate mandatory for vessel loading',
    });
  } else if (/ALUMINUM|STEEL|BEARING|VALVE|PIPE|AUTO|MOTORCYCLE|IGNITION|UTENSIL|KITCHEN/.test(upperTxt)) {
    itemNewsCategoryHint = 'HARDWARE_AUTO';
    if (ym >= 202406) {
      bisRequired = true;
      riskScore = Math.max(riskScore, 42);
      weightedPoints.push({
        weight: 72,
        text: 'BIS Check (India Port): Check BIS Steel/Metal QCO or spare-part exemption + anti-dumping — Reason: Heavy metal goods undergo extra weight & HS checks',
      });
    } else {
      bisRequired = false;
      riskScore = Math.min(riskScore, 28);
      weightedPoints.push({
        weight: 48,
        text: 'No BIS Required (Pre-mid-2024): Standard metal/hardware invoice & HS check — Reason: Before strict Metal QCO mandate',
      });
    }
    weightedPoints.push({
      weight: 45,
      text: 'China Port Export Rule: Standard export declaration + SOLAS heavy cargo weight verification',
    });
  } else if (evalRes.cargoType === 'custom') {
    bisRequired = false;
    riskScore = Math.max(riskScore, 66);
    weightedPoints.push({
      weight: 82,
      text: 'Customs RMS Sensitive (India Port): No specific BIS noted, keep HS value exact — Reason: Flagged for random Customs RMS verification',
    });
    weightedPoints.push({
      weight: 56,
      text: whGroup.groupKey === 'YIWU_GROUP'
        ? 'China Port Export (Yiwu 1039): Multi-HSN declaration check'
        : 'China Port Export (GZ/Nansha): Pre-screen HS valuation',
    });
  } else {
    bisRequired = false;
    riskScore = Math.min(riskScore, 24);
    weightedPoints.push({
      weight: 60,
      text: 'No BIS Required (India Port): General cargo — Reason: Low inspection risk with zero BIS, Brand/IPR, or Dangerous Goods triggers',
    });
    weightedPoints.push({
      weight: 50,
      text: chinaOriginText,
    });
    weightedPoints.push({
      weight: 40,
      text: 'India Import Clearance (Nhava Sheva/Mundra): Easy Green Channel using Invoice, Packing List & Bill of Entry',
    });
  }

  // Heavy cargo & labeller screening weights
  const wtVal = parseMetricNumber(doc.weight);
  const volVal = parseMetricNumber(doc.volume);
  if (wtVal > 0 && volVal > 0 && wtVal / volVal > 260) {
    riskScore += 5;
    weightedPoints.push({
      weight: 64,
      text: `Heavy Cargo Weight Factor (+5% Risk): Density ${Math.round(wtVal / volVal)} kg/m³ requires extra SOLAS/axle weight check`,
    });
  }
  if (doc.isLabblerGoods) {
    riskScore += 6;
    weightedPoints.push({
      weight: 66,
      text: 'Labeller / Marking Factor (+6% Risk): Extra sticker/labeller remark raises China-India customs checking chance',
    });
  }

  // Apply ML learned seasonal clearance pattern & category load rate weights
  const ms = opts.context?.modelState;
  if (ms) {
    const monthProf = ms.learnedConstraints?.monthlyClearanceProfiles?.[String(monthNum)];
    if (monthProf?.clearanceDifficulty === 'STRICT') {
      riskScore += 6;
      weightedPoints.push({
        weight: 58,
        text: `Seasonal Clearance Window (+6% Risk): Historical ${monthProf.monthLabel || 'Month'} shows stricter/slower customs checks`,
      });
    } else if (monthProf?.clearanceDifficulty === 'SMOOTH') {
      riskScore -= 4;
      weightedPoints.push({
        weight: 28,
        text: `Seasonal Clearance Window (-4% Risk): Historical ${monthProf.monthLabel || 'Month'} shows smooth port clearance`,
      });
    }
    const catStats = ms.featureWeights?.categoryLoadRates?.[evalRes.itemCategory];
    if (catStats && Number(catStats.sampleCount || 0) >= 3) {
      if (Number(catStats.loadRate || 0) < 0.55) {
        riskScore += 5;
        weightedPoints.push({
          weight: 54,
          text: 'ML Pattern Factor (+5% Risk): Similar category lots historically needed careful splitting across containers',
        });
      } else if (Number(catStats.loadRate || 0) >= 0.85 && !bisRequired) {
        riskScore -= 3;
        weightedPoints.push({
          weight: 25,
          text: 'ML Pattern Factor (-3% Risk): Strong historical on-time loading & clean clearance rate',
        });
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
        weightedPoints.push({
          weight: 68,
          text: 'Live/Timeframe News (-6% Risk): Rule relaxation or BIS extension active in this date window',
        });
        break;
      } else if (/\b(strict|mandatory|qco|hold|sampling|scan|ban|crackdown|delay|backlog)\b/i.test(titleDesc)) {
        riskScore += 6;
        weightedPoints.push({
          weight: 74,
          text: 'Live/Timeframe News (+6% Risk): Strict BIS/RMS customs inspection alert active around this date',
        });
        break;
      }
    }
  }

  // Ensure standard Port Paperwork baseline point always appears as lowest-priority item if fewer than 4 points
  if (weightedPoints.length < 4) {
    weightedPoints.push({
      weight: 15,
      text: 'Standard Documents: Keep Commercial Invoice, Packing List, HSN Code & Bill of Entry ready',
    });
  }

  // Determine Goods Stage Status: Goods Delivered | In Container (Not Delivered) | In Warehouse
  const contNameClean = String(opts.containerName || doc.container || '').trim();
  const contStatClean = String(opts.containerStatus || doc.status || '').trim();
  const etaClean = String(opts.eta || doc.eta || doc.destinationDate || '').trim();
  const delDateClean = parseCleanIsoDate(opts.deliveryDate || doc.deliveryDate || '');
  const isItemDelivered =
    Boolean(opts.isDelivered ?? doc.isDelivered) ||
    /^delivered$/i.test(contStatClean) ||
    /^delivered$/i.test(String(doc.status || '')) ||
    doc.unloadStatus === 'fully_sent' ||
    doc.goodsReceivedStatus === 'full';
  const remQtyNum = doc.remainingQuantity !== undefined && doc.remainingQuantity !== null ? Number(doc.remainingQuantity) : null;
  const loadedQtyNum = doc.loadedQuantity !== undefined && doc.loadedQuantity !== null ? Number(doc.loadedQuantity) : 0;
  const isItemInContainer =
    !isItemDelivered &&
    (opts.isLoaded ||
      Boolean(contNameClean) ||
      /^fully loaded$/i.test(String(doc.status || '')) ||
      /transit|processing/i.test(contStatClean) ||
      (loadedQtyNum > 0 && remQtyNum !== null && remQtyNum <= 0));

  const cargoLocationStatus: CargoLocationStatus = isItemDelivered
    ? 'Goods Delivered'
    : isItemInContainer
    ? 'In Container (Not Delivered)'
    : 'In Warehouse';

  if (cargoLocationStatus === 'Goods Delivered') {
    weightedPoints.push({
      weight: 96,
      text: `Goods Status — DELIVERED${delDateClean ? ` (${delDateClean})` : ''}${contNameClean ? ` via Container ${contNameClean}` : ''}: Cleared & delivered cleanly`,
    });
  } else if (cargoLocationStatus === 'In Container (Not Delivered)') {
    weightedPoints.push({
      weight: 84,
      text: `Goods Status — IN CONTAINER (Not Delivered Yet)${contNameClean ? ` [${contNameClean}]` : ''}${cleanLoadingDate ? ` • Loaded ${cleanLoadingDate}` : ''}${etaClean && etaClean !== 'N/A' && etaClean !== 'Pending' ? ` • ETA ${etaClean}` : ''}${contStatClean && !/^fully loaded$/i.test(contStatClean) ? ` (${contStatClean})` : ''}`,
    });
  } else {
    weightedPoints.push({
      weight: 78,
      text: `Goods Status — IN WAREHOUSE (${doc.warehouse || 'China WH'})${cleanReceiptDate ? ` since ${cleanReceiptDate}` : ''}${loadedQtyNum > 0 && remQtyNum && remQtyNum > 0 ? ` — ${remQtyNum} CTN still in warehouse (${loadedQtyNum} CTN loaded)` : ' — Stored in warehouse, pending container loading'}`,
    });
  }

  // Sort highest impact weight first so #1 is the heaviest factor, then #2, #3, #4, #5...
  const sortedPoints = weightedPoints
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 5)
    .map((p, idx) => `${idx + 1}. ${p.text}`);

  const finalRiskPct = Math.max(5, Math.min(95, Math.round(riskScore)));
  const riskLabel: 'Low' | 'Medium' | 'High' | 'Very High' =
    finalRiskPct >= 75 ? 'Very High' : finalRiskPct >= 55 ? 'High' : finalRiskPct >= 29 ? 'Medium' : 'Low';

  const isExplicitlyBanned = /\b(VAPE|E-CIGARETTE|DRONE|UAV|LASER POINTER|COUNTERFEIT|REPLICA|FIRST COPY|WEAPON|PROHIBITED|BANNED|NARCOTIC)\b/i.test(upperTxt);
  const isHoldStatus = String(doc.salesStatus || '').toLowerCase() === 'hold';
  const movementStatus: MovementClearanceStatus =
    isHoldStatus || isExplicitlyBanned || (evalRes.cargoType === 'battery' && finalRiskPct >= 85) || (evalRes.cargoType === 'copy' && finalRiskPct >= 82)
      ? 'Movement Not Allowed'
      : bisRequired || finalRiskPct >= 35 || evalRes.cargoType !== 'normal'
      ? 'Movement Restricted'
      : 'Movement Allowed';

  const statusTag = opts.isLoaded ? `Loaded ${referenceDate}` : `Stock ${referenceDate}`;
  const bisBadge: 'BIS Required' | 'No BIS' = bisRequired ? 'BIS Required' : 'No BIS';

  const remark = `Risk: ${finalRiskPct}% (${riskLabel}) | ${cargoLocationStatus} | ${bisBadge} | ${movementStatus} | ${statusTag}\n${sortedPoints.join('\n')}`;

  return {
    remark,
    riskPct: finalRiskPct,
    riskLabel,
    bisRequired,
    bisTag: bisBadge,
    movementStatus,
    cargoLocationStatus,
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

  // Build container & shipment lookups for delivery / transit stage + loadingDate
  const containers = await Container.find({})
    .select('container loadingDate startDate status isDelivered eta destinationDate deliveryDate')
    .lean();
  const contMetaMap = new Map<string, any>();
  for (const c of containers as any[]) {
    const k = String(c.container || '').trim().toUpperCase();
    if (k) contMetaMap.set(k, c);
  }

  // Build receipt -> latest shipment lookup for WarehouseReceipts
  const allShipsForStage = await Shipment.find({})
    .select('receipt container loadingDate startDate status isDelivered eta destinationDate deliveryDate')
    .lean();
  const shipByReceiptMap = new Map<string, any>();
  for (const sh of allShipsForStage as any[]) {
    const rk = String(sh.receipt || '').trim().toUpperCase();
    if (!rk) continue;
    const prev = shipByReceiptMap.get(rk);
    const shDel = Boolean(sh.isDelivered || /^delivered$/i.test(String(sh.status || '')));
    if (!prev || shDel) shipByReceiptMap.set(rk, sh);
  }

  // 1. Update WarehouseReceipts (Delivered | In Container | In Warehouse)
  const whQuery: Record<string, any> = options?.receiptFilter ? { ...options.receiptFilter } : {};
  const whDocs = await WarehouseReceipt.find(whQuery)
    .select(
      '_id receipt warehouse date status stockstatus isDelivered deliveryDate unloadStatus goodsReceivedStatus loadedQuantity commodity english chinese notes remarks isLabblerGoods mainMarka subMarka party items goodsItems quantity remainingQuantity weight volume type salesStatus salesRemarks salesRemarksUpdatedBy salesRemarksLockedBySalesHead'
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

    const mappedShip = shipByReceiptMap.get(String(doc.receipt || '').trim().toUpperCase());
    const contKey = String(mappedShip?.container || '').trim().toUpperCase();
    const contMeta = contKey ? contMetaMap.get(contKey) : null;
    const resolvedLd = parseCleanIsoDate(mappedShip?.loadingDate || contMeta?.loadingDate || contMeta?.startDate || '');
    const resolvedDelivered = Boolean(
      doc.isDelivered ||
        /^delivered$/i.test(String(doc.status || '')) ||
        mappedShip?.isDelivered ||
        /^delivered$/i.test(String(mappedShip?.status || '')) ||
        contMeta?.isDelivered ||
        /^delivered$/i.test(String(contMeta?.status || ''))
    );

    const comp = buildSimpleEnglishClearanceRemark(doc, {
      isLoaded: Boolean(mappedShip?.container),
      loadingDate: resolvedLd,
      receiptDate: doc.date,
      containerName: mappedShip?.container || '',
      containerStatus: contMeta?.status || mappedShip?.status || doc.status || '',
      isDelivered: resolvedDelivered,
      deliveryDate: doc.deliveryDate || mappedShip?.deliveryDate || contMeta?.deliveryDate || '',
      eta: contMeta?.eta || mappedShip?.eta || contMeta?.destinationDate || '',
      context,
    });
    if (doc.salesRemarks === comp.remark && doc.cargoLocationStatus === comp.cargoLocationStatus) continue;

    whOps.push({
      updateOne: {
        filter: { _id: doc._id },
        update: {
          $set: {
            salesRemarks: comp.remark,
            salesRemarksUpdatedAt: now,
            salesRemarksUpdatedBy: 'auto_ml_customs',
            clearanceRiskPct: comp.riskPct,
            bisRequired: comp.bisRequired,
            clearanceMovementStatus: comp.movementStatus,
            cargoLocationStatus: comp.cargoLocationStatus,
          },
        },
      },
    });
  }

  let warehouseUpdated = 0;
  if (whOps.length > 0) {
    const whChunks: any[][] = [];
    for (let i = 0; i < whOps.length; i += 500) whChunks.push(whOps.slice(i, i + 500));
    const whResults = await Promise.all(whChunks.map((chunk) => WarehouseReceipt.bulkWrite(chunk, { ordered: false })));
    warehouseUpdated = whResults.reduce((sum, r, idx) => sum + (r.modifiedCount || whChunks[idx].length), 0);
  }

  // 2. Update Shipments (Loaded / In Container / Delivered -> Loading Date)
  const shQuery: Record<string, any> = options?.shipmentFilter ? { ...options.shipmentFilter } : {};
  const shDocs = await Shipment.find(shQuery)
    .select(
      '_id receipt container warehouse date loadingDate startDate status isDelivered deliveryDate eta destinationDate unloadStatus commodity english chinese notes remarks isLabblerGoods mainMarka subMarka party goodsItems quantity weight volume type salesStatus salesRemarks salesRemarksUpdatedBy salesRemarksLockedBySalesHead'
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
    const contMeta = cKey ? contMetaMap.get(cKey) : null;
    const resolvedLoadingDate = parseCleanIsoDate(s.loadingDate || s.startDate) || parseCleanIsoDate(contMeta?.loadingDate || contMeta?.startDate) || '';
    const resolvedDelivered = Boolean(
      s.isDelivered ||
        /^delivered$/i.test(String(s.status || '')) ||
        contMeta?.isDelivered ||
        /^delivered$/i.test(String(contMeta?.status || ''))
    );

    const comp = buildSimpleEnglishClearanceRemark(s, {
      isLoaded: true,
      loadingDate: resolvedLoadingDate,
      receiptDate: s.date,
      containerName: s.container || contMeta?.container || '',
      containerStatus: contMeta?.status || s.status || '',
      isDelivered: resolvedDelivered,
      deliveryDate: s.deliveryDate || contMeta?.deliveryDate || '',
      eta: contMeta?.eta || s.eta || contMeta?.destinationDate || s.destinationDate || '',
      context,
    });
    if (s.salesRemarks === comp.remark && s.cargoLocationStatus === comp.cargoLocationStatus) continue;

    shOps.push({
      updateOne: {
        filter: { _id: s._id },
        update: {
          $set: {
            salesRemarks: comp.remark,
            salesRemarksUpdatedAt: now,
            salesRemarksUpdatedBy: 'auto_ml_customs',
            clearanceRiskPct: comp.riskPct,
            bisRequired: comp.bisRequired,
            clearanceMovementStatus: comp.movementStatus,
            cargoLocationStatus: comp.cargoLocationStatus,
          },
        },
      },
    });
  }

  let shipmentUpdated = 0;
  if (shOps.length > 0) {
    const shChunks: any[][] = [];
    for (let i = 0; i < shOps.length; i += 500) shChunks.push(shOps.slice(i, i + 500));
    const shResults = await Promise.all(shChunks.map((chunk) => Shipment.bulkWrite(chunk, { ordered: false })));
    shipmentUpdated = shResults.reduce((sum, r, idx) => sum + (r.modifiedCount || shChunks[idx].length), 0);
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

