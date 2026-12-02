import { evaluateItemCustomsRisk, resolveWarehouseGroup } from '@/lib/customsRulesEngine';
import { parseMetricNumber } from '@/lib/metricUtils';
import LoadingPlanModelState from '@/models/LoadingPlanModelState';
import { TradeNewsModel } from '@/lib/tradeNewsService';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import Shipment from '@/models/Shipment';
import Container from '@/models/Container';
import AiCommodityBisCache from '@/models/AiCommodityBisCache';
import { executeDualAiCompletion } from '@/lib/dualAiService';

export interface RemarkComputationContext {
  modelState?: any;
  tradeNews?: any[];
  aiBisMap?: Map<string, any>;
}

function normalizeCommodityCacheKey(raw?: string): string {
  return String(raw || '').trim().toUpperCase().replace(/\s+/g, ' ');
}

export type MovementClearanceStatus = 'Movement Allowed' | 'Movement Restricted' | 'Movement Not Allowed';
export type CargoLocationStatus = 'Goods Delivered' | 'In Container (Not Delivered)' | 'In Warehouse';

export interface AiClearanceFlagDetails {
  bisStandard: string;
  bisFrom: string;
  bisUntil: string;
  riskReasons: string[];
  movementReason: string;
  chinaRule: string;
  indiaRule: string;
  ruleBasis: 'loading_date' | 'today_rules';
  referenceDate: string;
  splitNote: string;
  aiProvider: string;
}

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
  details: AiClearanceFlagDetails;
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
    forceTodayWarehouseEvaluation?: boolean;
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

  const contNameCleanPre = String(opts.containerName || doc.container || '').trim();
  const contStatCleanPre = String(opts.containerStatus || doc.status || '').trim();
  const isActuallyLoadedOrDelivered =
    !opts.forceTodayWarehouseEvaluation &&
    (opts.isLoaded ||
      Boolean(contNameCleanPre) ||
      Boolean(opts.isDelivered ?? doc.isDelivered) ||
      /^(delivered|fully loaded)$/i.test(String(doc.status || '')) ||
      /transit|processing|delivered/i.test(contStatCleanPre));

  // STRICT DATE RULE:
  // - Loaded / Delivered items: evaluate rules as per Container Loading Date
  // - Unloaded / In Warehouse items: evaluate rules strictly as per TODAY'S current rules
  let referenceDate = todayIso;
  let dateSource: 'Loading Date' | 'Receipt Date' | 'Current Date' = 'Current Date';
  if (isActuallyLoadedOrDelivered) {
    if (cleanLoadingDate) {
      referenceDate = cleanLoadingDate;
      dateSource = 'Loading Date';
    } else if (cleanReceiptDate) {
      referenceDate = cleanReceiptDate;
      dateSource = 'Receipt Date';
    }
  } else {
    referenceDate = todayIso;
    dateSource = 'Current Date';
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

  const commKeyEn = normalizeCommodityCacheKey(doc.english || doc.commodity || '');
  const commKeyRaw = normalizeCommodityCacheKey(doc.commodity || doc.english || '');
  const aiEntry = opts.context?.aiBisMap?.get(commKeyEn) || opts.context?.aiBisMap?.get(commKeyRaw);

  // Weighted Point-by-Point factors (sorted highest weight -> lowest weight at #1, #2, #3, #4...)
  let riskScore = evalRes.riskScore;
  let bisRequired = false;
  let itemNewsCategoryHint = '';
  const weightedPoints: Array<{ weight: number; text: string }> = [];

  if (aiEntry && !/REPLICA|FIRST COPY/i.test(upperTxt)) {
    const effYm = Number(aiEntry.bisEffectiveYm || 0);
    const ruleAppliesAtRefDate = effYm <= 0 || ym >= effYm;
    bisRequired = Boolean(aiEntry.bisRequired) && ruleAppliesAtRefDate;
    itemNewsCategoryHint = String(aiEntry.legalRequirementCategory || '');

    if (bisRequired) {
      riskScore = Math.max(riskScore, Number(aiEntry.baseRiskPct || 66));
      weightedPoints.push({
        weight: 90,
        text: `BIS Required${aiEntry.bisStandard ? ` (${aiEntry.bisStandard})` : ''} — Reason: ${aiEntry.reasonSimple || aiEntry.indiaRuleSimple}`,
      });
      weightedPoints.push({
        weight: 60,
        text: aiEntry.indiaRuleSimple || 'India Port: Valid BIS certificate & English labeling mandatory',
      });
      weightedPoints.push({
        weight: 48,
        text: aiEntry.chinaRuleSimple || chinaOriginText,
      });
    } else if (aiEntry.bisRequired && !ruleAppliesAtRefDate && isActuallyLoadedOrDelivered) {
      bisRequired = false;
      riskScore = Math.min(Number(aiEntry.baseRiskPct || 35), 34);
      weightedPoints.push({
        weight: 68,
        text: `No BIS at Loading Time (${referenceDate}) — Loaded before ${aiEntry.bisStandard || 'BIS QCO'} (${Math.floor(effYm / 100)}-${String(effYm % 100).padStart(2, '0')}); Standard Invoice & HS check applied`,
      });
      weightedPoints.push({
        weight: 46,
        text: aiEntry.chinaRuleSimple || chinaOriginText,
      });
    } else {
      bisRequired = false;
      riskScore = Number(aiEntry.baseRiskPct || (aiEntry.legalRequirementCategory === 'CHEM_COSMETIC' ? 70 : 16));
      weightedPoints.push({
        weight: aiEntry.legalRequirementCategory === 'CHEM_COSMETIC' || aiEntry.legalRequirementCategory === 'BRAND_IPR' ? 88 : 60,
        text: `${aiEntry.legalRequirementCategory === 'CHEM_COSMETIC' ? 'CDSCO / MSDS Rule (No BIS)' : aiEntry.legalRequirementCategory === 'BRAND_IPR' ? 'Brand / IPR Rule (No BIS)' : 'No BIS Required'} — Reason: ${aiEntry.reasonSimple || 'General non-BIS commodity'}`,
      });
      weightedPoints.push({
        weight: 48,
        text: aiEntry.indiaRuleSimple || 'India Port: Standard Invoice, Packing List & Bill of Entry',
      });
      weightedPoints.push({
        weight: 42,
        text: aiEntry.chinaRuleSimple || chinaOriginText,
      });
    }
  } else if (/BATTERY|LITHIUM|JUMP STARTER|POWER BANK|SOLAR|CELL/.test(upperTxt) || evalRes.cargoType === 'battery') {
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
    !opts.forceTodayWarehouseEvaluation &&
    (Boolean(opts.isDelivered ?? doc.isDelivered) ||
      /^delivered$/i.test(contStatClean) ||
      /^delivered$/i.test(String(doc.status || '')) ||
      doc.unloadStatus === 'fully_sent' ||
      doc.goodsReceivedStatus === 'full');
  const remQtyNum = doc.remainingQuantity !== undefined && doc.remainingQuantity !== null ? Number(doc.remainingQuantity) : null;
  const loadedQtyNum = doc.loadedQuantity !== undefined && doc.loadedQuantity !== null ? Number(doc.loadedQuantity) : 0;
  const isItemInContainer =
    !opts.forceTodayWarehouseEvaluation &&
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
    isHoldStatus ||
    isExplicitlyBanned ||
    aiEntry?.movementRule === 'Movement Not Allowed' ||
    (evalRes.cargoType === 'battery' && finalRiskPct >= 85) ||
    (evalRes.cargoType === 'copy' && finalRiskPct >= 82)
      ? 'Movement Not Allowed'
      : bisRequired || aiEntry?.movementRule === 'Movement Restricted' || finalRiskPct >= 35 || evalRes.cargoType !== 'normal'
      ? 'Movement Restricted'
      : 'Movement Allowed';

  const statusTag = isActuallyLoadedOrDelivered ? `Loaded ${referenceDate} (One-Time)` : `Today Rules ${todayIso} (Daily 12AM)`;
  const bisBadge: 'BIS Required' | 'No BIS' = bisRequired ? 'BIS Required' : 'No BIS';

  // Build exact BIS Effective Dates & Flag Tooltip Breakdown
  const inferBisDates = (): { bisStandard: string; bisFrom: string; bisUntil: string } => {
    const std = String(aiEntry?.bisStandard || '').trim();
    const effYm = Number(aiEntry?.bisEffectiveYm || 0);
    const fmtYm = (n: number) => (n > 200000 ? `${Math.floor(n / 100)}-${String(n % 100).padStart(2, '0')}-01` : '');
    if (bisRequired) {
      const derivedStd =
        std ||
        (itemNewsCategoryHint === 'TOYS_BIS'
          ? 'IS 9873 (Toys QCO)'
          : itemNewsCategoryHint === 'FOOTWEAR_BIS'
          ? 'IS 17043 (Footwear QCO)'
          : itemNewsCategoryHint === 'ELECTRONICS_BIS'
          ? 'IS 62368 / CRS R-No'
          : itemNewsCategoryHint === 'BATTERY_POWER'
          ? 'IS 16046 (Battery QCO)'
          : itemNewsCategoryHint === 'HARDWARE_AUTO'
          ? 'Steel/Metal QCO'
          : 'India BIS QCO');
      const derivedFrom =
        fmtYm(effYm) ||
        (itemNewsCategoryHint === 'TOYS_BIS'
          ? '2021-01-01'
          : itemNewsCategoryHint === 'FOOTWEAR_BIS'
          ? '2024-08-01'
          : itemNewsCategoryHint === 'ELECTRONICS_BIS'
          ? '2023-01-01'
          : itemNewsCategoryHint === 'BATTERY_POWER'
          ? '2022-08-01'
          : itemNewsCategoryHint === 'HARDWARE_AUTO'
          ? '2024-06-01'
          : '2023-01-01');
      return {
        bisStandard: derivedStd,
        bisFrom: derivedFrom,
        bisUntil: 'Active / Currently Enforced',
      };
    }
    if (aiEntry?.bisRequired && effYm > 0 && ym < effYm) {
      return {
        bisStandard: std || 'Pre-QCO Window',
        bisFrom: fmtYm(effYm),
        bisUntil: `Exempted at Loading (${referenceDate}) — Before BIS start date`,
      };
    }
    if (itemNewsCategoryHint === 'TOYS_BIS' && ym < 202101) {
      return { bisStandard: 'Toys IS-9873', bisFrom: '2021-01-01', bisUntil: `Exempted on ${referenceDate}` };
    }
    if (itemNewsCategoryHint === 'FOOTWEAR_BIS' && ym < 202307) {
      return { bisStandard: 'Footwear IS-17043', bisFrom: '2023-07-01', bisUntil: `Exempted on ${referenceDate}` };
    }
    return {
      bisStandard: aiEntry?.legalRequirementCategory === 'CHEM_COSMETIC' ? 'CDSCO / MSDS (No BIS)' : 'No BIS Mandatory',
      bisFrom: 'N/A (Not under BIS QCO)',
      bisUntil: aiEntry?.legalRequirementCategory === 'NORMAL_GENERAL' ? 'Permanent / No BIS Required' : 'Non-BIS Category',
    };
  };

  const bisTimeline = inferBisDates();
  const totalQtyNum = Number(doc.quantity || 0);
  const splitNote =
    loadedQtyNum > 0 && remQtyNum !== null && remQtyNum > 0
      ? `Partly Loaded Receipt: ${loadedQtyNum} CTN Loaded (Container Loading Date), ${remQtyNum} CTN Remaining in Warehouse (Updated Daily 12 AM using Today Rules)`
      : cargoLocationStatus === 'Goods Delivered'
      ? `Delivered Cargo${contNameClean ? ` [${contNameClean}]` : ''} — Locked at Loading Date ${referenceDate}`
      : cargoLocationStatus === 'In Container (Not Delivered)'
      ? `Loaded in Container${contNameClean ? ` [${contNameClean}]` : ''} — Evaluated One-Time using Loading Date ${referenceDate}`
      : `In Warehouse (${totalQtyNum || remQtyNum || 0} CTN) — Recalculated Daily at 12:00 AM using Today Rules (${todayIso})`;

  const movementReason =
    movementStatus === 'Movement Not Allowed'
      ? isHoldStatus
        ? 'Put on HOLD by Sales — Blocked from loading until released'
        : 'High compliance/banned/replica/DG risk — Deferred from container loading'
      : movementStatus === 'Movement Restricted'
      ? bisRequired
        ? `BIS (${bisTimeline.bisStandard}) mandatory from ${bisTimeline.bisFrom} — Load only with valid BIS / split control`
        : 'Customs RMS / CDSCO / weight check applies — Load carefully with full packing/HS docs'
      : 'Safe general goods with No BIS & Green Channel customs clearance — Ready for loading';

  const chinaRule =
    aiEntry?.chinaRuleSimple ||
    weightedPoints.find((p) => /china/i.test(p.text))?.text ||
    chinaOriginText;
  const indiaRule =
    aiEntry?.indiaRuleSimple ||
    weightedPoints.find((p) => /india/i.test(p.text))?.text ||
    'India Port: Standard Invoice, Packing List & Bill of Entry';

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
    details: {
      bisStandard: bisTimeline.bisStandard,
      bisFrom: bisTimeline.bisFrom,
      bisUntil: bisTimeline.bisUntil,
      riskReasons: sortedPoints,
      movementReason,
      chinaRule,
      indiaRule,
      ruleBasis: isActuallyLoadedOrDelivered ? 'loading_date' : 'today_rules',
      referenceDate,
      splitNote,
      aiProvider: aiEntry?.aiProvider || 'customs_ml_rules',
    },
  };
}

export async function loadRemarkComputationContext(): Promise<RemarkComputationContext> {
  const [modelState, tradeNews, aiCacheDocs] = await Promise.all([
    LoadingPlanModelState.findOne({ modelKey: 'primary_loading_plan_model' }).lean().catch(() => null),
    TradeNewsModel.find({}).sort({ publishedAt: -1 }).limit(120).lean().catch(() => []),
    AiCommodityBisCache.find({}).lean().catch(() => []),
  ]);
  const aiBisMap = new Map<string, any>();
  for (const doc of aiCacheDocs as any[]) {
    if (doc.commodityKey) aiBisMap.set(String(doc.commodityKey).toUpperCase(), doc);
  }
  return { modelState, tradeNews, aiBisMap };
}

/**
 * Verifies any brand-new unknown commodities with AI API (Groq/Gemini) and caches them in MongoDB
 * so new uploaded or created warehouse items always receive accurate BIS & China-India clearance rules.
 */
export async function ensureAiVerificationForCommodities(commodityNames: string[]): Promise<number> {
  const uniqueKeys = new Map<string, string>();
  for (const raw of commodityNames) {
    const s = String(raw || '').trim();
    if (!s || s === 'N/A' || s === '//') continue;
    const k = normalizeCommodityCacheKey(s);
    if (k && !uniqueKeys.has(k)) uniqueKeys.set(k, s);
  }
  if (uniqueKeys.size === 0) return 0;

  const existing = await AiCommodityBisCache.find({
    commodityKey: { $in: Array.from(uniqueKeys.keys()) },
  })
    .select('commodityKey')
    .lean();
  const existingSet = new Set((existing as any[]).map((e) => String(e.commodityKey)));
  const missing = Array.from(uniqueKeys.entries())
    .filter(([k]) => !existingSet.has(k))
    .slice(0, 35);
  if (missing.length === 0) return 0;

  const { text, provider } = await executeDualAiCompletion({
    systemPrompt: `You are an expert India-China Customs & BIS Compliance Officer (2024-2026 rules).
Return ONLY a valid JSON array: [{"i":number,"b":0|1,"c":"TOY|FOOT|ELEC|BAT|CHEM|METAL|IPR|CUST|GEN","m":"A|R|N","r":10..90,"s":"short note"}]
b=1 ONLY when India legally mandates BIS QCO/CRS on import. Generic auto/machine spare parts, bags, fabric, general tools, household plastics, cosmetics/chemicals (use c="CHEM", b=0) do NOT have BIS.`,
    userPrompt: missing.map(([, sample], idx) => `${idx}: ${sample}`).join('\n'),
    temperature: 0.05,
    maxTokens: 1800,
    actionContext: 'sales_bis_verify',
  });
  if (!text) return 0;

  const match = text.match(/\[[\s\S]*\]/);
  if (!match) return 0;
  let parsed: any[] = [];
  try {
    parsed = JSON.parse(match[0]);
  } catch {
    return 0;
  }

  const catMap: Record<string, { full: string; std: string; ym: number; why: string; cn: string; inRule: string }> = {
    TOY: { full: 'TOYS_BIS', std: 'IS 9873', ym: 202101, why: 'Toys require BIS IS-9873 test & English MRP label', cn: 'China Port: HS & carton check OK', inRule: 'India Port: Toys BIS IS-9873 & MRP label mandatory' },
    FOOT: { full: 'FOOTWEAR_BIS', std: 'IS 17043', ym: 202408, why: 'Footwear falls under active India BIS QCO (IS-17043)', cn: 'China Port: Footwear export check OK', inRule: 'India Port: Footwear BIS IS-17043 & box label required' },
    ELEC: { full: 'ELECTRONICS_BIS', std: 'IS 62368', ym: 202301, why: 'Electronics/LED/adapter requires BIS CRS R-Number', cn: 'China Port: Electronics declaration & battery check', inRule: 'India Port: BIS CRS R-Number (IS 62368) required' },
    BAT: { full: 'BATTERY_POWER', std: 'IS 16046', ym: 202208, why: 'Battery/lithium requires UN38.3 DG & BIS IS-16046', cn: 'China Port: UN38.3, DG Cert & charge <=30%', inRule: 'India Port: BIS IS-16046 & IMDG DG check required' },
    CHEM: { full: 'CHEM_COSMETIC', std: 'CDSCO/MSDS', ym: 202012, why: 'Chemical/cosmetic needs China MSDS & India CDSCO NOC (No BIS)', cn: 'China Port: MSDS safety sheet required', inRule: 'India Port: CDSCO NOC & MSDS lab check (No BIS)' },
    METAL: { full: 'METAL_QCO', std: 'BIS Steel/Metal QCO', ym: 202406, why: 'Steel/metal QCO item checked under BIS & weight rules', cn: 'China Port: Export + SOLAS weight check', inRule: 'India Port: Check BIS Metal QCO or spare exemption' },
    IPR: { full: 'BRAND_IPR', std: 'IPR 2007', ym: 200701, why: 'Brand/logo risks Customs IPR hold without brand letter', cn: 'China Port: Brand IP check', inRule: 'India Port: Strict Customs IPR verification (No BIS)' },
    CUST: { full: 'CUSTOMS_SENSITIVE', std: 'RMS Check', ym: 202001, why: 'Subject to random Customs RMS HS/valuation check', cn: 'China Port: Accurate HS & packing declaration', inRule: 'India Port: RMS valuation & invoice check' },
    GEN: { full: 'NORMAL_GENERAL', std: '', ym: 0, why: 'General goods/parts — no BIS, Brand/IPR, or DG requirement', cn: 'China Port: Standard export clearance OK', inRule: 'India Port: No BIS required — easy Green Channel clearance' },
  };

  const ops: any[] = [];
  for (const row of parsed) {
    const pair = missing[Number(row?.i)];
    if (!pair) continue;
    const [key, sample] = pair;
    const tpl = catMap[row.c] || catMap.GEN;
    const bisReq = Boolean(row.b === 1 || row.b === true);
    const mv = row.m === 'N' ? 'Movement Not Allowed' : row.m === 'R' ? 'Movement Restricted' : bisReq ? 'Movement Restricted' : 'Movement Allowed';
    ops.push({
      updateOne: {
        filter: { commodityKey: key },
        update: {
          $set: {
            commodityKey: key,
            sampleName: sample,
            bisRequired: bisReq,
            bisStandard: bisReq ? tpl.std : '',
            bisEffectiveYm: bisReq ? tpl.ym : 0,
            legalRequirementCategory: tpl.full,
            movementRule: mv,
            baseRiskPct: Math.max(8, Math.min(92, Number(row.r || (bisReq ? 68 : 16)))),
            reasonSimple: row.s ? `${tpl.why} (${row.s})` : tpl.why,
            chinaRuleSimple: tpl.cn,
            indiaRuleSimple: tpl.inRule,
            aiProvider: provider,
            verifiedAt: new Date(),
          },
        },
        upsert: true,
      },
    });
  }
  if (ops.length > 0) {
    await AiCommodityBisCache.bulkWrite(ops, { ordered: false }).catch(() => null);
  }
  return ops.length;
}

/**
 * Populates or refreshes timeframe-aware clearance remarks & interactive flag details across WarehouseReceipts
 * and Shipments while keeping the `salesRemarks` field strictly exclusive to manual Sales Head notes.
 * - Remaining warehouse cargo (including Partly Loaded remaining cartons): updated DAILY using Today's rules.
 * - Loaded / Delivered container shipments: evaluated ONE-TIME strictly using Container Loading Date.
 */
export async function backfillAllSalesClearanceRemarks(options?: {
  forceAll?: boolean;
  scope?: 'all' | 'warehouse' | 'shipments';
  receiptFilter?: Record<string, any>;
  shipmentFilter?: Record<string, any>;
  batchLimit?: number;
}): Promise<{
  warehouseProcessed: number;
  warehouseUpdated: number;
  shipmentProcessed: number;
  shipmentUpdated: number;
  skippedAlreadyEvaluated: number;
  clearedAutoSalesRemarks: number;
  totalProcessed: number;
}> {
  const context = await loadRemarkComputationContext();
  const forceAll = Boolean(options?.forceAll);
  const scope = options?.scope || 'all';
  const doWh = scope === 'all' || scope === 'warehouse';
  const doSh = scope === 'all' || scope === 'shipments';

  const containers = await Container.find({})
    .select('container loadingDate startDate status isDelivered eta destinationDate deliveryDate')
    .lean();
  const contMetaMap = new Map<string, any>();
  for (const c of containers as any[]) {
    const k = String(c.container || '').trim().toUpperCase();
    if (k) contMetaMap.set(k, c);
  }

  let warehouseUpdated = 0;
  let whProcessed = 0;
  let shipmentUpdated = 0;
  let shProcessed = 0;
  let skippedAlreadyEvaluated = 0;
  let clearedAutoSalesRemarks = 0;
  const now = new Date();

  if (doWh) {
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

    const whQuery: Record<string, any> = options?.receiptFilter ? { ...options.receiptFilter } : {};
    let whCursor = WarehouseReceipt.find(whQuery).select(
      '_id receipt warehouse date status stockstatus isDelivered deliveryDate unloadStatus goodsReceivedStatus loadedQuantity commodity english chinese notes remarks isLabblerGoods mainMarka subMarka party items goodsItems quantity remainingQuantity weight volume type salesStatus salesRemarks salesRemarksUpdatedBy salesRemarksLockedBySalesHead aiClearanceSummary aiRemarksEvaluatedOnce clearanceRiskPct bisRequired clearanceMovementStatus cargoLocationStatus'
    );
    if (options?.batchLimit && options.batchLimit > 0) {
      whCursor = whCursor.limit(options.batchLimit);
    }
    const whDocs = await whCursor.lean();
    whProcessed = whDocs.length;

    const whOps: any[] = [];
    for (const doc of whDocs as any[]) {
      const mappedShip = shipByReceiptMap.get(String(doc.receipt || '').trim().toUpperCase());
      const contKey = String(mappedShip?.container || '').trim().toUpperCase();
      const contMeta = contKey ? contMetaMap.get(contKey) : null;
      const resolvedLd = parseCleanIsoDate(mappedShip?.loadingDate || contMeta?.loadingDate || contMeta?.startDate || '');
      const remQty = doc.remainingQuantity !== undefined && doc.remainingQuantity !== null ? Number(doc.remainingQuantity) : null;
      const hasWarehouseBalance = !doc.isDelivered && !/^delivered$/i.test(String(doc.status || '')) && (remQty === null || remQty > 0);
      const resolvedDelivered = Boolean(
        doc.isDelivered ||
          /^delivered$/i.test(String(doc.status || '')) ||
          (!hasWarehouseBalance && (mappedShip?.isDelivered || /^delivered$/i.test(String(mappedShip?.status || '')) || contMeta?.isDelivered))
      );

      const isFullyLoadedNoRem = !hasWarehouseBalance && Boolean(mappedShip?.container || resolvedDelivered);
      if (!forceAll && isFullyLoadedNoRem && doc.aiRemarksEvaluatedOnce && doc.aiClearanceSummary) {
        skippedAlreadyEvaluated++;
        continue;
      }

      const comp = buildSimpleEnglishClearanceRemark(doc, {
        isLoaded: isFullyLoadedNoRem,
        forceTodayWarehouseEvaluation: hasWarehouseBalance,
        loadingDate: isFullyLoadedNoRem ? resolvedLd : '',
        receiptDate: doc.date,
        containerName: mappedShip?.container || '',
        containerStatus: contMeta?.status || mappedShip?.status || doc.status || '',
        isDelivered: resolvedDelivered,
        deliveryDate: doc.deliveryDate || mappedShip?.deliveryDate || contMeta?.deliveryDate || '',
        eta: contMeta?.eta || mappedShip?.eta || contMeta?.destinationDate || '',
        context,
      });

      const wasOldAutoSalesRemark =
        !doc.salesRemarksLockedBySalesHead &&
        Boolean(doc.salesRemarks) &&
        (doc.salesRemarksUpdatedBy === 'auto_ml_customs' || /^Risk:\s*\d+%/i.test(String(doc.salesRemarks)));

      if (
        !wasOldAutoSalesRemark &&
        doc.aiClearanceSummary === comp.remark &&
        doc.cargoLocationStatus === comp.cargoLocationStatus &&
        doc.bisRequired === comp.bisRequired
      ) {
        continue;
      }

      const setObj: Record<string, any> = {
        aiClearanceSummary: comp.remark,
        aiClearanceDetails: comp.details,
        clearanceRiskPct: comp.riskPct,
        bisRequired: comp.bisRequired,
        clearanceMovementStatus: comp.movementStatus,
        cargoLocationStatus: comp.cargoLocationStatus,
        aiRemarksEvaluatedAt: now,
        aiRemarksEvaluatedOnce: comp.details.ruleBasis === 'loading_date',
      };
      if (wasOldAutoSalesRemark) {
        setObj.salesRemarks = '';
        setObj.salesRemarksUpdatedBy = '';
        clearedAutoSalesRemarks++;
      }

      whOps.push({
        updateOne: {
          filter: { _id: doc._id },
          update: { $set: setObj },
        },
      });
    }

    if (whOps.length > 0) {
      for (let i = 0; i < whOps.length; i += 400) {
        const chunk = whOps.slice(i, i + 400);
        const r = await WarehouseReceipt.bulkWrite(chunk, { ordered: false });
        warehouseUpdated += r.modifiedCount || chunk.length;
      }
    }
  }

  // 2. Update Shipments (Loaded / In Container / Delivered -> Container Loading Date ONCE)
  if (doSh) {
    const shQuery: Record<string, any> = options?.shipmentFilter ? { ...options.shipmentFilter } : {};
    let shCursor = Shipment.find(shQuery).select(
      '_id receipt container warehouse date loadingDate startDate status isDelivered deliveryDate eta destinationDate unloadStatus commodity english chinese notes remarks isLabblerGoods mainMarka subMarka party goodsItems quantity weight volume type salesStatus salesRemarks salesRemarksUpdatedBy salesRemarksLockedBySalesHead aiClearanceSummary aiRemarksEvaluatedOnce clearanceRiskPct bisRequired clearanceMovementStatus cargoLocationStatus'
    );
    if (options?.batchLimit && options.batchLimit > 0) {
      shCursor = shCursor.limit(options.batchLimit);
    }
    const shDocs = await shCursor.lean();
    shProcessed = shDocs.length;

    const shOps: any[] = [];
    for (const s of shDocs as any[]) {
      if (!forceAll && s.aiRemarksEvaluatedOnce && s.aiClearanceSummary) {
        skippedAlreadyEvaluated++;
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

      const wasOldAutoSalesRemark =
        !s.salesRemarksLockedBySalesHead &&
        Boolean(s.salesRemarks) &&
        (s.salesRemarksUpdatedBy === 'auto_ml_customs' || /^Risk:\s*\d+%/i.test(String(s.salesRemarks)));

      if (
        !wasOldAutoSalesRemark &&
        s.aiClearanceSummary === comp.remark &&
        s.cargoLocationStatus === comp.cargoLocationStatus &&
        s.bisRequired === comp.bisRequired
      ) {
        continue;
      }

      const setObj: Record<string, any> = {
        aiClearanceSummary: comp.remark,
        aiClearanceDetails: comp.details,
        clearanceRiskPct: comp.riskPct,
        bisRequired: comp.bisRequired,
        clearanceMovementStatus: comp.movementStatus,
        cargoLocationStatus: comp.cargoLocationStatus,
        aiRemarksEvaluatedAt: now,
        aiRemarksEvaluatedOnce: true,
      };
      if (wasOldAutoSalesRemark) {
        setObj.salesRemarks = '';
        setObj.salesRemarksUpdatedBy = '';
        clearedAutoSalesRemarks++;
      }

      shOps.push({
        updateOne: {
          filter: { _id: s._id },
          update: { $set: setObj },
        },
      });
    }

    if (shOps.length > 0) {
      for (let i = 0; i < shOps.length; i += 400) {
        const chunk = shOps.slice(i, i + 400);
        const r = await Shipment.bulkWrite(chunk, { ordered: false });
        shipmentUpdated += r.modifiedCount || chunk.length;
      }
    }
  }

  return {
    warehouseProcessed: whProcessed,
    warehouseUpdated,
    shipmentProcessed: shProcessed,
    shipmentUpdated,
    skippedAlreadyEvaluated,
    clearedAutoSalesRemarks,
    totalProcessed: whProcessed + shProcessed,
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

