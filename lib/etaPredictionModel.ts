import { connectToDatabase } from '@/lib/mongodb';
import Container from '@/models/Container';
import EtaTrainingSnapshot, { INewsSnapshotItem } from '@/models/EtaTrainingSnapshot';
import { TradeNewsModel, fetchAndStoreTradeNews } from '@/lib/tradeNewsService';
import {
  addFilingBufferDays,
  calculateContainerEtaDates,
  calculateRailTransitInfo,
  isRailOutDestination,
  parseFlexibleDate,
  parseReceiptDate,
} from '@/lib/dateUtils';
import { computeContainerStatus } from '@/lib/containerStatus';

export interface INewsFeatureContext {
  newsCount: number;
  hasCustomsNews: boolean;
  hasCongestionNews: boolean;
  hasRedSeaOrLineNews: boolean;
  hasWeatherOrRailNews: boolean;
  newsRiskScore: number; // 0 to 100
  newsDelayAdjustmentDays: number; // 0 to 4 days suggested risk buffer for ML baseline
  newsSnapshot: INewsSnapshotItem[];
}

export interface IHistoricalCarrierStats {
  byKey: Map<string, { sumDays: number; count: number; avgDays: number }>;
  globalAvgOceanDays: number;
  globalDeliveredCount: number;
}

export interface IEtaModelPrediction {
  baseEta: string;
  mlPredictedPortDate: string;
  modelPredictedEta: string;
  estimatedDestinationDate: string;
  seaPortKey: string;
  dryPortKey: string;
  railDistanceKm: number;
  railTransitDays: number;
  clearanceDays: number;
  oceanTransitDaysUsed: number;
  historicalSampleCount: number;
  modelPredictedTotalDays: number | null;
  modelConfidence: number;
  newsRiskScore: number;
  modelMethod: string;
  transportMode: string;
  currentTransportMode: string;
  transportModeTransitions: string[];
  modelFactors: string[];
}

function toYmdFlexible(val?: string | Date | null): string {
  if (!val) return '';
  if (val instanceof Date) {
    return isNaN(val.getTime()) ? '' : val.toISOString().slice(0, 10);
  }
  const s = String(val).trim();
  if (!s || /^(—|-|n\/a|pending|in transit)$/i.test(s)) return '';
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const flex = parseFlexibleDate(s);
  if (flex?.iso) return flex.iso;
  const parsed = parseReceiptDate(s);
  if (parsed && !isNaN(parsed.getTime())) return parsed.toISOString().slice(0, 10);
  return '';
}

function getIstDateString(date = new Date()): string {
  const istMs = date.getTime() + 330 * 60 * 1000;
  return new Date(istMs).toISOString().slice(0, 10);
}

function normalizeCarrierName(rawLine?: string): string {
  const upper = String(rawLine || '').toUpperCase().trim();
  if (!upper || upper === '—' || upper === 'DEFAULT') return 'UNKNOWN';
  if (upper.includes('CMA')) return 'CMA CGM';
  if (upper.includes('MSC')) return 'MSC';
  if (upper.includes('MAERSK') || upper.includes('MSK')) return 'MAERSK';
  if (upper.includes('COSCO')) return 'COSCO';
  if (upper.includes('OOCL')) return 'OOCL';
  if (upper.includes('ONE')) return 'ONE';
  if (upper.includes('HAPAG')) return 'HAPAG-LLOYD';
  if (upper.includes('EVERGREEN')) return 'EVERGREEN';
  if (upper.includes('WAN HAI') || upper.includes('WHL')) return 'WAN HAI';
  if (upper.includes('YANG MING') || upper.includes('YML')) return 'YANG MING';
  return upper;
}

function diffDaysYmd(later?: string, earlier?: string): number | null {
  if (!later || !earlier) return null;
  const d1 = parseReceiptDate(later);
  const d2 = parseReceiptDate(earlier);
  if (!d1 || !d2 || isNaN(d1.getTime()) || isNaN(d2.getTime())) return null;
  return Math.round((d1.getTime() - d2.getTime()) / 86400000);
}

/**
 * Extracts structured numeric risk features from recent TradeNews articles.
 */
export async function buildNewsFeatureContext(daysLookback = 14): Promise<INewsFeatureContext> {
  const cutoff = new Date(Date.now() - daysLookback * 86400000);
  let articles: any[] = await TradeNewsModel.find({
    $or: [{ publishedAt: { $gte: cutoff } }, { createdAt: { $gte: cutoff } }],
  })
    .sort({ publishedAt: -1, createdAt: -1 })
    .limit(15)
    .lean();

  if (articles.length === 0) {
    // Fallback: get latest stored news or trigger one fresh fetch non-fatally
    articles = await TradeNewsModel.find({}).sort({ publishedAt: -1, createdAt: -1 }).limit(10).lean();
    if (articles.length === 0) {
      await fetchAndStoreTradeNews().catch(() => null);
      articles = await TradeNewsModel.find({}).sort({ publishedAt: -1, createdAt: -1 }).limit(10).lean();
    }
  }

  let hasCustomsNews = false;
  let hasCongestionNews = false;
  let hasRedSeaOrLineNews = false;
  let hasWeatherOrRailNews = false;

  const newsSnapshot: INewsSnapshotItem[] = [];
  for (const a of articles) {
    const text = `${a.title || ''} ${a.description || ''} ${a.category || ''}`.toLowerCase();
    if (/custom|icegate|tariff|rms|bis|duty|import/i.test(text)) hasCustomsNews = true;
    if (/congest|backlog|rollover|queue|delay|port|berth|colombo|singapore/i.test(text)) hasCongestionNews = true;
    if (/red sea|blank sailing|cape of good hope|maersk|msc|cosco|cma|carrier|freight/i.test(text)) hasRedSeaOrLineNews = true;
    if (/weather|monsoon|typhoon|rail|concor|rake|strike|disrupt/i.test(text)) hasWeatherOrRailNews = true;

    newsSnapshot.push({
      title: String(a.title || '').slice(0, 180),
      category: String(a.category || 'trade_policy'),
      source: String(a.source || 'Maritime News'),
      publishedAt: a.publishedAt || a.createdAt,
    });
  }

  let score = 0;
  if (articles.length > 0) score += Math.min(20, articles.length * 2);
  if (hasCustomsNews) score += 20;
  if (hasCongestionNews) score += 25;
  if (hasRedSeaOrLineNews) score += 20;
  if (hasWeatherOrRailNews) score += 15;
  const newsRiskScore = Math.min(100, score);

  // Conservative ML risk buffer: 0d normal, +1d moderate, +2d high, +3d severe
  const newsDelayAdjustmentDays =
    newsRiskScore >= 80 ? 3 : newsRiskScore >= 55 ? 2 : newsRiskScore >= 30 ? 1 : 0;

  return {
    newsCount: articles.length,
    hasCustomsNews,
    hasCongestionNews,
    hasRedSeaOrLineNews,
    hasWeatherOrRailNews,
    newsRiskScore,
    newsDelayAdjustmentDays,
    newsSnapshot: newsSnapshot.slice(0, 8),
  };
}

/**
 * Learns historical baseline transit durations per (ShippingLine + Warehouse + SeaPort) from delivered containers.
 */
export async function buildHistoricalCarrierStats(): Promise<IHistoricalCarrierStats> {
  const deliveredDocs: any[] = await Container.find({
    isDelivered: true,
    loadingDate: { $exists: true, $ne: '' },
  })
    .select('shippingLine warehouse shippedTo loadingDate startDate portDate rawEta deliveryDate')
    .lean();

  const byKey = new Map<string, { sumDays: number; count: number; avgDays: number }>();
  let globalSum = 0;
  let globalCount = 0;

  for (const d of deliveredDocs) {
    const load = d.loadingDate || d.startDate || '';
    const port = d.portDate || d.rawEta || '';
    const oceanDays = diffDaysYmd(port, load);
    if (oceanDays === null || oceanDays < 10 || oceanDays > 55) continue;

    globalSum += oceanDays;
    globalCount++;

    const carrier = normalizeCarrierName(d.shippingLine);
    const wh = String(d.warehouse || 'UNKNOWN').toUpperCase().trim();
    const { seaPort } = calculateRailTransitInfo(d.shippedTo);

    const keys = [
      `${carrier}|${wh}|${seaPort}`,
      `${carrier}|${seaPort}`,
      `${carrier}`,
    ];
    for (const k of keys) {
      const cur = byKey.get(k) || { sumDays: 0, count: 0, avgDays: oceanDays };
      cur.sumDays += oceanDays;
      cur.count += 1;
      cur.avgDays = Math.round((cur.sumDays / cur.count) * 10) / 10;
      byKey.set(k, cur);
    }
  }

  return {
    byKey,
    globalAvgOceanDays: globalCount > 0 ? Math.round((globalSum / globalCount) * 10) / 10 : 22,
    globalDeliveredCount: deliveredDocs.length,
  };
}

/**
 * Predictive ETA Model combining:
 * 1) Historical Carrier + Warehouse + SeaPort baseline (empirical Bayesian smoothing)
 * 2) Indian Railway distance-based speed rule (ceil(distanceKm / 250 km/day)) + 10d ICD / 15d SeaPort clearance
 * 3) Live Trade News disruption risk adjustment
 */
export function predictProperEta(
  containerDoc: any,
  histStats: IHistoricalCarrierStats,
  newsCtx: INewsFeatureContext
): IEtaModelPrediction {
  const remarks = Array.isArray(containerDoc.remarks) ? containerDoc.remarks : [];
  const shippedTo = String(containerDoc.shippedTo || containerDoc.destination || '');
  const isRail = isRailOutDestination(shippedTo, remarks);
  const railInfo = calculateRailTransitInfo(shippedTo, remarks);
  const clearanceDays = isRail ? 10 : 15;
  const railTransitDays = isRail ? railInfo.railTransitDays : 0;

  const carrier = normalizeCarrierName(containerDoc.shippingLine);
  const wh = String(containerDoc.warehouse || 'UNKNOWN').toUpperCase().trim();
  const specificStats =
    histStats.byKey.get(`${carrier}|${wh}|${railInfo.seaPort}`) ||
    histStats.byKey.get(`${carrier}|${railInfo.seaPort}`) ||
    histStats.byKey.get(carrier);

  const sampleCount = specificStats?.count || 0;
  // Shrink toward global/prior 22d when historical samples are sparse
  const priorWeight = 3;
  const oceanTransitDaysUsed =
    sampleCount > 0 && specificStats
      ? Math.round(
          ((specificStats.sumDays + priorWeight * histStats.globalAvgOceanDays) /
            (sampleCount + priorWeight)) *
            10
        ) / 10
      : histStats.globalAvgOceanDays;

  const rawLoadDate = toYmdFlexible(containerDoc.loadingDate) || toYmdFlexible(containerDoc.startDate);
  const fallbackCreatedYmd = toYmdFlexible(containerDoc.allottedActualAt || containerDoc.createdAt);
  const loadDate = rawLoadDate || (fallbackCreatedYmd ? addFilingBufferDays(fallbackCreatedYmd, -2) : '');
  const confirmedPortDate =
    toYmdFlexible(containerDoc.portDate) || toYmdFlexible(containerDoc.rawEta);

  const modelFactors: string[] = [];
  // Pure ML-predicted Sea Port Date strictly from Loading Date + Carrier/Warehouse/Port historical ocean transit + News adjustment
  // So Admin & Agent can compare ML Port Date (in Red) side-by-side against Carrier/DB Port Date
  const mlOceanDaysRounded = Math.round(oceanTransitDaysUsed + (newsCtx.newsDelayAdjustmentDays >= 2 ? 1 : 0));
  const mlPredictedPortDate = /^\d{4}-\d{2}-\d{2}$/.test(loadDate)
    ? addFilingBufferDays(loadDate, mlOceanDaysRounded)
    : confirmedPortDate || 'Pending';

  let estimatedPortDate = confirmedPortDate;

  if (!estimatedPortDate && /^\d{4}-\d{2}-\d{2}$/.test(loadDate)) {
    estimatedPortDate = mlPredictedPortDate;
    modelFactors.push(`ML Estimated Sea Port Date from Load (${loadDate}) + ${oceanTransitDaysUsed}d ocean avg`);
  } else if (estimatedPortDate) {
    modelFactors.push(`Carrier/DB Port Date ${estimatedPortDate} vs ML Port Est ${mlPredictedPortDate}`);
  }

  let baseDestDate = 'Pending';
  let baseEta = 'Pending';
  if (estimatedPortDate) {
    const calc = calculateContainerEtaDates(estimatedPortDate, isRail, undefined, shippedTo, remarks);
    baseDestDate = calc.destinationDate;
    baseEta = calc.eta;
  }

  // If container has a confirmed Port Date within next few days or already arrived at port, news impact is lighter on ocean leg
  const todayStr = getIstDateString();
  const isAtOrNearPort = Boolean(confirmedPortDate && confirmedPortDate <= addFilingBufferDays(todayStr, 3));
  const effectiveNewsAdj = isAtOrNearPort
    ? (newsCtx.hasCustomsNews || newsCtx.hasCongestionNews ? Math.min(2, newsCtx.newsDelayAdjustmentDays) : 0)
    : newsCtx.newsDelayAdjustmentDays;

  // ML Predicted ETA derives independently from ML Predicted Port Date (+ rail/sea clearance + news risk)
  // so DB vs Agent vs ML 3-way comparison is always distinct and meaningful.
  const mlBaseFromPredictedPort =
    mlPredictedPortDate && mlPredictedPortDate !== 'Pending'
      ? calculateContainerEtaDates(mlPredictedPortDate, isRail, undefined, shippedTo, remarks).eta
      : baseEta;
  const anchorEtaForMl = mlBaseFromPredictedPort !== 'Pending' ? mlBaseFromPredictedPort : baseEta;

  const modelPredictedEta =
    anchorEtaForMl !== 'Pending' && effectiveNewsAdj > 0
      ? addFilingBufferDays(anchorEtaForMl, effectiveNewsAdj)
      : anchorEtaForMl;

  if (isRail) {
    modelFactors.push(
      `Rail (${railInfo.seaPort} -> ${railInfo.dryPort}: ${railInfo.distanceKm} km @ 250 km/d = ${railTransitDays}d) + 10d ICD clearance`
    );
  } else {
    modelFactors.push(`Sea Port Final (${railInfo.seaPort}) + 15d clearance`);
  }
  if (effectiveNewsAdj > 0) {
    modelFactors.push(`News Risk Score ${newsCtx.newsRiskScore}/100 (+${effectiveNewsAdj}d buffer)`);
  }

  const totalDays = diffDaysYmd(modelPredictedEta, loadDate);
  let confidence = 0.65;
  if (confirmedPortDate) confidence += 0.15;
  if (sampleCount >= 3) confidence += 0.1;
  if (newsCtx.newsRiskScore >= 60) confidence -= 0.08;
  confidence = Math.max(0.45, Math.min(0.95, Math.round(confidence * 100) / 100));

  const transportMode = isRail ? 'SEA_TO_RAIL_TO_ICD' : 'SEA_DIRECT_ROAD';
  const transportModeTransitions = isRail
    ? ['ORIGIN_WAREHOUSE_ROAD', 'OCEAN_VESSEL', 'SEA_PORT', 'RAIL_RAKE_CONCOR', 'DRY_PORT_ICD', 'LOCAL_ROAD_DELIVERY']
    : ['ORIGIN_WAREHOUSE_ROAD', 'OCEAN_VESSEL', 'SEA_PORT', 'LOCAL_ROAD_DELIVERY'];

  const destStr = String(containerDoc.destinationDate || '').slice(0, 10);
  let currentTransportMode = 'OCEAN_VESSEL';
  if (containerDoc.isDelivered) {
    currentTransportMode = 'DELIVERED';
  } else if (isRail && destStr && /^\d{4}-\d{2}-\d{2}$/.test(destStr) && destStr <= todayStr) {
    currentTransportMode = 'ICD_CUSTOMS';
  } else if (confirmedPortDate && confirmedPortDate <= todayStr) {
    currentTransportMode = isRail ? 'RAIL_RAKE' : 'LOCAL_ROAD';
  }

  return {
    baseEta,
    mlPredictedPortDate,
    modelPredictedEta,
    estimatedDestinationDate: baseDestDate,
    seaPortKey: railInfo.seaPort,
    dryPortKey: isRail ? railInfo.dryPort : 'SEA_PORT_FINAL',
    railDistanceKm: isRail ? railInfo.distanceKm : 0,
    railTransitDays,
    clearanceDays,
    oceanTransitDaysUsed,
    historicalSampleCount: sampleCount,
    modelPredictedTotalDays: totalDays,
    modelConfidence: confidence,
    newsRiskScore: newsCtx.newsRiskScore,
    modelMethod: 'Empirical Bayesian Regression + Distance Rail + News Risk',
    transportMode,
    currentTransportMode,
    transportModeTransitions,
    modelFactors,
  };
}

/**
 * Records/upserts daily feature snapshots (Shipping Line, Loading Time, Warehouse, ETA, News)
 * for all active In-Transit containers starting Nov 30, and backfills ground-truth labels on delivered ones.
 */
export async function recordDailyEtaTrainingSnapshots(options?: {
  snapshotDate?: string;
  recordedSource?: string;
}): Promise<{
  snapshotDate: string;
  activeTrackedCount: number;
  upsertedCount: number;
  labeledDeliveredCount: number;
  newsRiskScore: number;
}> {
  await connectToDatabase();
  const snapshotDate = options?.snapshotDate || getIstDateString();
  const recordedSource = options?.recordedSource || 'auto_recorder';

  const [newsCtx, histStats, activeContainers, deliveredContainers] = await Promise.all([
    buildNewsFeatureContext(14),
    buildHistoricalCarrierStats(),
    Container.find({ isDelivered: { $ne: true } }).lean(),
    Container.find({ isDelivered: true, deliveryDate: { $exists: true, $ne: '' } })
      .select('container deliveryDate loadingDate startDate')
      .lean(),
  ]);

  let upsertedCount = 0;
  for (const c of activeContainers as any[]) {
    const loadDateStr = String(c.loadingDate || c.startDate || '').slice(0, 10);
    const loadDateObj = parseReceiptDate(loadDateStr);
    const loadingDayOfWeek = loadDateObj && !isNaN(loadDateObj.getTime()) ? loadDateObj.getUTCDay() : null;
    const loadingMonth = loadDateObj && !isNaN(loadDateObj.getTime()) ? loadDateObj.getUTCMonth() + 1 : null;
    const daysSinceLoading = loadDateStr ? diffDaysYmd(snapshotDate, loadDateStr) : null;

    const remarks = Array.isArray(c.remarks) ? c.remarks : [];
    const prediction = predictProperEta(c, histStats, newsCtx);
    const computedStatusObj = computeContainerStatus({
      container: c.container,
      containerNumber: c.containerNumber,
      portDate: c.portDate,
      rawEta: c.rawEta,
      destinationDate: c.destinationDate,
      eta: c.eta,
      isDelivered: c.isDelivered,
      deliveryDate: c.deliveryDate,
      remarks,
      shippedTo: c.shippedTo,
    });
    const computedStatus = computedStatusObj.status;

    const isRail = isRailOutDestination(c.shippedTo, remarks);

    await EtaTrainingSnapshot.findOneAndUpdate(
      { container: c.container, snapshotDate },
      {
        $set: {
          snapshotDate,
          container: c.container,
          containerNumber: c.containerNumber || '',
          blNumber: c.blNumber || '',
          shippingLine: c.shippingLine || '',
          normalizedCarrier: normalizeCarrierName(c.shippingLine),
          warehouse: c.warehouse || '',
          shippedFrom: c.shippedFrom || '',
          shippedTo: c.shippedTo || '',
          destinationPort: prediction.seaPortKey,
          transportMode: prediction.transportMode,
          currentTransportMode: prediction.currentTransportMode,
          transportModeTransitions: prediction.transportModeTransitions,
          isRailOut: isRail,
          seaPortKey: prediction.seaPortKey,
          dryPortKey: prediction.dryPortKey,
          railDistanceKm: prediction.railDistanceKm,
          loadingDate: loadDateStr,
          loadingDayOfWeek,
          loadingMonth,
          daysSinceLoading,
          rawEta: c.rawEta || '',
          portDate: c.portDate || '',
          estimatedDestinationDate:
            c.destinationDate && c.destinationDate !== 'Pending' && c.destinationDate !== 'N/A'
              ? c.destinationDate
              : prediction.estimatedDestinationDate,
          predictedEta:
            c.eta && c.eta !== 'Pending' && c.eta !== 'N/A' ? c.eta : prediction.baseEta,
          previousEta: c.previousEta || '',
          railTransitDays: prediction.railTransitDays,
          clearanceDays: prediction.clearanceDays,
          oceanTransitDaysUsed: prediction.oceanTransitDaysUsed,
          historicalSampleCount: prediction.historicalSampleCount,
          modelPredictedEta: prediction.modelPredictedEta,
          modelPredictedTotalDays: prediction.modelPredictedTotalDays,
          modelConfidence: prediction.modelConfidence,
          modelFactors: prediction.modelFactors,
          newsCount: newsCtx.newsCount,
          hasCustomsNews: newsCtx.hasCustomsNews,
          hasCongestionNews: newsCtx.hasCongestionNews,
          hasRedSeaOrLineNews: newsCtx.hasRedSeaOrLineNews,
          hasWeatherOrRailNews: newsCtx.hasWeatherOrRailNews,
          newsRiskScore: newsCtx.newsRiskScore,
          newsSnapshot: newsCtx.newsSnapshot,
          containerStatus: computedStatus,
          isDelivered: Boolean(c.isDelivered),
          recordedSource,
        },
      },
      { upsert: true, new: true }
    );
    upsertedCount++;
  }

  // Backfill supervised ground-truth labels on past snapshots once containers become Delivered
  let labeledDeliveredCount = 0;
  for (const d of deliveredContainers as any[]) {
    const delDate = String(d.deliveryDate || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(delDate)) continue;
    const openSnaps: any[] = await EtaTrainingSnapshot.find({
      container: d.container,
      isDelivered: false,
    }).lean();

    for (const s of openSnaps) {
      const actualTotal = diffDaysYmd(delDate, s.loadingDate || d.loadingDate || d.startDate);
      const etaErr = diffDaysYmd(delDate, s.modelPredictedEta !== 'Pending' ? s.modelPredictedEta : s.predictedEta);
      await EtaTrainingSnapshot.updateOne(
        { _id: s._id },
        {
          $set: {
            isDelivered: true,
            containerStatus: 'Delivered',
            actualDeliveryDate: delDate,
            actualTotalTransitDays: actualTotal,
            etaErrorDays: etaErr,
          },
        }
      );
      labeledDeliveredCount++;
    }
  }

  return {
    snapshotDate,
    activeTrackedCount: activeContainers.length,
    upsertedCount,
    labeledDeliveredCount,
    newsRiskScore: newsCtx.newsRiskScore,
  };
}
