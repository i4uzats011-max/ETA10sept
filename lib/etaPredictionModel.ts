import { connectToDatabase } from '@/lib/mongodb';
import Container from '@/models/Container';
import Shipment from '@/models/Shipment';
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

export interface IStageStatsBucket {
  sumDays: number;
  count: number;
  avgDays: number;
  minDays: number;
  maxDays: number;
  maeDays: number;
  stdDays: number;
}

export interface IHistoricalCarrierStats {
  byKey: Map<string, { sumDays: number; count: number; avgDays: number }>;
  stageByKey: Map<string, IStageStatsBucket>;
  globalAvgReceiptToLoadDays: number;
  globalAvgOceanDays: number;
  globalAvgPortToDryPortDays: number;
  globalAvgDryPortToDeliveryDays: number;
  globalAvgSeaClearanceBufferDays: number;
  globalAvgDryClearanceBufferDays: number;
  globalAvgReceiptToDeliveryDays: number;
  globalStageStats: {
    receiptToLoad: IStageStatsBucket;
    loadToPort: IStageStatsBucket;
    portToDryPort: IStageStatsBucket;
    dryPortToDelivery: IStageStatsBucket;
    receiptToDelivery: IStageStatsBucket;
  };
  globalDeliveredCount: number;
}

export interface IStageStepPrediction {
  step: number;
  key: string;
  fromLabel: string;
  toLabel: string;
  fromDate: string;
  toDate: string;
  expectedDays: number;
  errorMarginDays: number;
  historicalSampleCount: number;
  source: 'actual' | 'ml_learned' | 'distance_rule';
}

export interface IPairwiseTimestampMetric {
  fromKey: string;
  toKey: string;
  fromDate: string;
  toDate: string;
  days: number;
  learnedAvgDays: number | null;
  errorMarginDays: number | null;
  isErrorFlagged?: boolean;
  pairErrorReason?: string;
}

export interface IEtaModelPrediction {
  baseEta: string;
  myEta: string;
  mlEtaFromAnchor: string;
  myClearanceBufferDays: number;
  mlEstimatedBufferDays: number;
  mlPredictedPortDate: string;
  modelPredictedEta: string;
  estimatedDestinationDate: string;
  predictedRailOutDate: string;
  predictedDeliveryDate: string;
  seaPortKey: string;
  dryPortKey: string;
  railDistanceKm: number;
  railTransitDays: number;
  clearanceDays: number;
  oceanTransitDaysUsed: number;
  step1ReceiptToLoadDays: number | null;
  step2LoadToPortDays: number;
  step3PortToRailDays: number;
  step4RailToDryPortDays: number;
  step5DryPortToEtaDays: number;
  step6EtaToDeliveryDays: number;
  overallReceiptToDeliveryDays: number | null;
  stageBreakdown: IStageStepPrediction[];
  historicalSampleCount: number;
  modelPredictedTotalDays: number | null;
  modelConfidence: number;
  newsRiskScore: number;
  modelMethod: string;
  transportMode: string;
  currentTransportMode: string;
  transportModeTransitions: string[];
  modelFactors: string[];
  mlErrorDetected: boolean;
  mlErrors: string[];
  mlRecommendedMethod: string;
  mlCorrectedPortDate: string;
  mlCorrectedDestDate: string;
  mlCorrectedEta: string;
  mlExtraBufferDays: number;
  pairwiseIntervals: IPairwiseTimestampMetric[];
}

export function createEmptyHistoricalStats(): IHistoricalCarrierStats {
  const emptyBucket = (avg: number): IStageStatsBucket => ({
    sumDays: 0,
    count: 0,
    avgDays: avg,
    minDays: avg,
    maxDays: avg,
    maeDays: 0,
    stdDays: 0,
  });
  return {
    byKey: new Map(),
    stageByKey: new Map(),
    globalAvgReceiptToLoadDays: 7,
    globalAvgOceanDays: 22,
    globalAvgPortToDryPortDays: 5,
    globalAvgDryPortToDeliveryDays: 10,
    globalAvgSeaClearanceBufferDays: 15,
    globalAvgDryClearanceBufferDays: 10,
    globalAvgReceiptToDeliveryDays: 44,
    globalStageStats: {
      receiptToLoad: emptyBucket(7),
      loadToPort: emptyBucket(22),
      portToDryPort: emptyBucket(5),
      dryPortToDelivery: emptyBucket(10),
      receiptToDelivery: emptyBucket(44),
    },
    globalDeliveredCount: 0,
  };
}

/**
 * Dynamically computes all pairwise combinations/permutations (nC2 ordered pairs)
 * across every available timestamp on a container (including any newly added remark milestones).
 */
export function computeDynamicTimestampPermutations(
  containerDoc: any,
  histStats: IHistoricalCarrierStats,
  earliestReceiptYmd?: string
): IPairwiseTimestampMetric[] {
  const milestones: Array<{ key: string; date: string }> = [];
  const pushMs = (key: string, raw?: string | Date | null) => {
    const ymd = toYmdFlexible(raw);
    if (ymd && ymd >= '2020-01-01') {
      milestones.push({ key, date: ymd });
    }
  };

  pushMs('warehouse_receipt', earliestReceiptYmd || containerDoc.earliestReceiptDate);
  pushMs('loading', containerDoc.loadingDate || containerDoc.startDate);
  pushMs('sea_port', containerDoc.portDate || containerDoc.rawEta);
  pushMs('dry_port', containerDoc.destinationDate);
  pushMs('eta', containerDoc.eta);
  pushMs('delivery', containerDoc.deliveryDate);

  // Dynamically append all unique dated remark milestones (supports any newly added timestamp)
  const remarks = Array.isArray(containerDoc.remarks) ? containerDoc.remarks : [];
  const seenRemarkDates = new Set<string>();
  remarks.forEach((r: any, idx: number) => {
    const rd = toYmdFlexible(r?.date);
    if (!rd || seenRemarkDates.has(rd)) return;
    seenRemarkDates.add(rd);
    const txt = String(r?.remarks || '').toUpperCase();
    const tag = txt.includes('LDB')
      ? 'ldb_track'
      : txt.includes('RAIL')
      ? 'rail_out'
      : txt.includes('DELIVER')
      ? 'remark_delivery'
      : `remark_${idx + 1}`;
    milestones.push({ key: `${tag}@${rd}`, date: rd });
  });

  const carrier = normalizeCarrierName(containerDoc.shippingLine);
  const legacyPairLookup: Record<string, IStageStatsBucket> = {
    'warehouse_receipt->loading': histStats.globalStageStats.receiptToLoad,
    'loading->sea_port': histStats.globalStageStats.loadToPort,
    'sea_port->dry_port': histStats.globalStageStats.portToDryPort,
    'dry_port->delivery': histStats.globalStageStats.dryPortToDelivery,
    'warehouse_receipt->delivery': histStats.globalStageStats.receiptToDelivery,
  };

  // Full directed permutation matrix: EVERY date point vs ALL other date points (A -> B and B -> A),
  // e.g. warehouse_receipt vs all dates, each date vs all dates, and all dates vs each date.
  const pairs: IPairwiseTimestampMetric[] = [];
  for (let i = 0; i < milestones.length; i++) {
    for (let j = 0; j < milestones.length; j++) {
      if (i === j) continue;
      const a = milestones[i];
      const b = milestones[j];
      if (a.key === b.key) continue;
      const days = diffDaysYmd(b.date, a.date);
      if (days === null || days < -180 || days > 180) continue;

      const baseA = a.key.split('@')[0];
      const baseB = b.key.split('@')[0];
      const bucket =
        histStats.stageByKey.get(`pair|${baseA}->${baseB}|${carrier}`) ||
        histStats.stageByKey.get(`pair|${baseA}->${baseB}`) ||
        legacyPairLookup[`${baseA}->${baseB}`];

      const learnedAvgDays = bucket && bucket.count > 0 ? bucket.avgDays : null;
      const errorMarginDays =
        learnedAvgDays !== null ? Math.round(Math.abs(days - learnedAvgDays) * 10) / 10 : null;
      const stdBound = bucket && bucket.count >= 3 ? Math.max(5, Math.round(bucket.stdDays * 2 * 10) / 10) : 10;
      const isPhysicalCorePair =
        !a.key.includes('@') &&
        !b.key.includes('@') &&
        a.key !== 'eta' &&
        b.key !== 'eta' &&
        i < j;
      const isErrorFlagged = Boolean(
        isPhysicalCorePair &&
          learnedAvgDays !== null &&
          errorMarginDays !== null &&
          errorMarginDays > stdBound
      );
      const pairErrorReason = isErrorFlagged
        ? `${baseA}->${baseB} is ${days}d vs learned avg ${learnedAvgDays}d (±${errorMarginDays}d > ${stdBound}d bound)`
        : undefined;

      pairs.push({
        fromKey: a.key,
        toKey: b.key,
        fromDate: a.date,
        toDate: b.date,
        days,
        learnedAvgDays,
        errorMarginDays,
        ...(isErrorFlagged ? { isErrorFlagged, pairErrorReason } : {}),
      });
    }
  }
  return pairs.slice(0, 120);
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

function summarizeValues(vals: number[], fallbackAvg: number): IStageStatsBucket {
  if (!vals || vals.length === 0) {
    return {
      sumDays: 0,
      count: 0,
      avgDays: fallbackAvg,
      minDays: fallbackAvg,
      maxDays: fallbackAvg,
      maeDays: 0,
      stdDays: 0,
    };
  }
  const count = vals.length;
  const sumDays = vals.reduce((a, b) => a + b, 0);
  const avgDays = Math.round((sumDays / count) * 10) / 10;
  const minDays = Math.min(...vals);
  const maxDays = Math.max(...vals);
  const maeDays = Math.round((vals.reduce((a, v) => a + Math.abs(v - avgDays), 0) / count) * 10) / 10;
  const variance = vals.reduce((a, v) => a + Math.pow(v - avgDays, 2), 0) / count;
  const stdDays = Math.round(Math.sqrt(variance) * 10) / 10;
  return { sumDays, count, avgDays, minDays, maxDays, maeDays, stdDays };
}

/**
 * Learns historical baseline transit durations & error margins (MAE / Std Dev) point-by-point:
 * 1) Receipt Date -> Loading Date (Warehouse dwell)
 * 2) Loading Date -> Sea Port Date (Ocean transit)
 * 3) Sea Port Date -> Dry Port / ICD Date (Rail transit)
 * 4) Dry Port Date -> Final Delivery Date (Clearance & Last Mile)
 * 5) Overall Receipt Date -> Final Delivery Date
 * Grouped across (ShippingLine + Warehouse + SeaPort + DryPort).
 */
export async function buildHistoricalCarrierStats(): Promise<IHistoricalCarrierStats> {
  const [deliveredDocs, shipmentDates]: [any[], any[]] = await Promise.all([
    Container.find({
      isDelivered: true,
      loadingDate: { $exists: true, $ne: '' },
    })
      .select('container shippingLine warehouse shippedTo loadingDate startDate portDate rawEta destinationDate eta deliveryDate')
      .lean(),
    Shipment.find({
      date: { $exists: true, $nin: ['', null, '—', 'N/A'] },
      container: { $exists: true, $nin: ['', null] },
    })
      .select('container date loadingDate startDate deliveryDate isDelivered shippingLine warehouse')
      .lean(),
  ]);

  // Earliest & per-shipment receipt dates mapped by container alias
  const earliestReceiptByContainer = new Map<string, string>();
  const receiptToLoadAll: number[] = [];
  const receiptToDelAll: number[] = [];
  const stageRawMap = new Map<string, number[]>();

  const pushStageVal = (stageKey: string, val: number) => {
    const arr = stageRawMap.get(stageKey) || [];
    arr.push(val);
    stageRawMap.set(stageKey, arr);
  };

  for (const s of shipmentDates) {
    const cAlias = String(s.container || '').trim().toUpperCase();
    const recYmd = toYmdFlexible(s.date);
    if (!cAlias || !recYmd || recYmd < '2020-01-01') continue;

    const prevEarliest = earliestReceiptByContainer.get(cAlias);
    if (!prevEarliest || recYmd < prevEarliest) {
      earliestReceiptByContainer.set(cAlias, recYmd);
    }

    const loadYmd = toYmdFlexible(s.loadingDate || s.startDate);
    if (loadYmd) {
      const r2l = diffDaysYmd(loadYmd, recYmd);
      if (r2l !== null && r2l >= 0 && r2l <= 90) {
        receiptToLoadAll.push(r2l);
        const carrier = normalizeCarrierName(s.shippingLine);
        const wh = String(s.warehouse || 'UNKNOWN').toUpperCase().trim();
        pushStageVal(`r2l|${carrier}|${wh}`, r2l);
        pushStageVal(`r2l|${wh}`, r2l);
        pushStageVal(`r2l|${carrier}`, r2l);
      }
    }

    const delYmd = toYmdFlexible(s.deliveryDate);
    if (s.isDelivered && delYmd) {
      const r2d = diffDaysYmd(delYmd, recYmd);
      if (r2d !== null && r2d >= 10 && r2d <= 150) {
        receiptToDelAll.push(r2d);
        const carrier = normalizeCarrierName(s.shippingLine);
        const wh = String(s.warehouse || 'UNKNOWN').toUpperCase().trim();
        pushStageVal(`r2d|${carrier}|${wh}`, r2d);
        pushStageVal(`r2d|${wh}`, r2d);
        pushStageVal(`r2d|${carrier}`, r2d);
      }
    }
  }

  const byKey = new Map<string, { sumDays: number; count: number; avgDays: number }>();
  const loadToPortAll: number[] = [];
  const portToDryAll: number[] = [];
  const dryToDelAll: number[] = [];
  const seaClearanceBufferAll: number[] = [];
  const dryClearanceBufferAll: number[] = [];

  for (const d of deliveredDocs) {
    const cAlias = String(d.container || '').trim().toUpperCase();
    const load = toYmdFlexible(d.loadingDate || d.startDate);
    const port = toYmdFlexible(d.portDate || d.rawEta);
    const dest = toYmdFlexible(d.destinationDate);
    const etaYmd = toYmdFlexible(d.eta);
    const deliv = toYmdFlexible(d.deliveryDate);

    const carrier = normalizeCarrierName(d.shippingLine);
    const wh = String(d.warehouse || 'UNKNOWN').toUpperCase().trim();
    const isRail = isRailOutDestination(d.shippedTo);
    const { seaPort, dryPort } = calculateRailTransitInfo(d.shippedTo);

    const oceanDays = diffDaysYmd(port, load);
    if (oceanDays !== null && oceanDays >= 10 && oceanDays <= 55) {
      loadToPortAll.push(oceanDays);
      const keys = [`${carrier}|${wh}|${seaPort}`, `${carrier}|${seaPort}`, `${carrier}`];
      for (const k of keys) {
        const cur = byKey.get(k) || { sumDays: 0, count: 0, avgDays: oceanDays };
        cur.sumDays += oceanDays;
        cur.count += 1;
        cur.avgDays = Math.round((cur.sumDays / cur.count) * 10) / 10;
        byKey.set(k, cur);
        pushStageVal(`l2p|${k}`, oceanDays);
      }
    }

    const p2dry = diffDaysYmd(dest, port);
    if (p2dry !== null && p2dry >= 0 && p2dry <= 45) {
      portToDryAll.push(p2dry);
      pushStageVal(`p2d|${seaPort}|${dryPort}`, p2dry);
      pushStageVal(`p2d|${seaPort}`, p2dry);
      pushStageVal(`p2d|${carrier}`, p2dry);
    }

    const anchorForDel = dest || port;
    const d2del = diffDaysYmd(deliv, anchorForDel);
    if (d2del !== null && d2del >= 0 && d2del <= 60) {
      dryToDelAll.push(d2del);
      pushStageVal(`d2del|${dryPort}`, d2del);
      pushStageVal(`d2del|${carrier}|${seaPort}`, d2del);
      pushStageVal(`d2del|${carrier}`, d2del);
    }

    // Separate route clearance buffer learning: Sea Port final vs Dry Port final
    if (!isRail && port && deliv) {
      const seaBuf = diffDaysYmd(deliv, port);
      if (seaBuf !== null && seaBuf >= 0 && seaBuf <= 45) {
        seaClearanceBufferAll.push(seaBuf);
        pushStageVal(`buf|sea_port_final|${carrier}`, seaBuf);
        pushStageVal(`buf|sea_port_final`, seaBuf);
      }
    } else if (isRail && (dest || port) && deliv) {
      const dryAnchor = dest || port;
      const dryBuf = diffDaysYmd(deliv, dryAnchor);
      if (dryBuf !== null && dryBuf >= 0 && dryBuf <= 45) {
        dryClearanceBufferAll.push(dryBuf);
        pushStageVal(`buf|dry_port_final|${dryPort}`, dryBuf);
        pushStageVal(`buf|dry_port_final|${carrier}`, dryBuf);
        pushStageVal(`buf|dry_port_final`, dryBuf);
      }
    }

    const earliestRec = earliestReceiptByContainer.get(cAlias);
    if (earliestRec && load) {
      const cr2l = diffDaysYmd(load, earliestRec);
      if (cr2l !== null && cr2l >= 0 && cr2l <= 90) {
        pushStageVal(`cr2l|${carrier}|${wh}`, cr2l);
        pushStageVal(`cr2l|${wh}`, cr2l);
      }
    }

    // Train ALL directed date permutations & combinations across every available milestone
    // (warehouse_receipt vs all dates, each date vs all dates, all dates vs each date)
    const corePoints: Array<{ key: string; date: string }> = [
      { key: 'warehouse_receipt', date: earliestRec || '' },
      { key: 'loading', date: load },
      { key: 'sea_port', date: port },
      { key: 'dry_port', date: dest },
      { key: 'eta', date: etaYmd },
      { key: 'delivery', date: deliv },
    ].filter((pt) => pt.date && pt.date >= '2020-01-01');

    for (let i = 0; i < corePoints.length; i++) {
      for (let j = 0; j < corePoints.length; j++) {
        if (i === j) continue;
        const a = corePoints[i];
        const b = corePoints[j];
        const pairDays = diffDaysYmd(b.date, a.date);
        if (pairDays !== null && pairDays >= -180 && pairDays <= 180) {
          pushStageVal(`pair|${a.key}->${b.key}`, pairDays);
          pushStageVal(`pair|${a.key}->${b.key}|${carrier}`, pairDays);
        }
      }
    }
  }

  const stageByKey = new Map<string, IStageStatsBucket>();
  for (const [k, arr] of stageRawMap.entries()) {
    stageByKey.set(k, summarizeValues(arr, 0));
  }

  const r2lStats = summarizeValues(receiptToLoadAll, 7);
  const l2pStats = summarizeValues(loadToPortAll, 22);
  const p2dStats = summarizeValues(portToDryAll, 5);
  const d2delStats = summarizeValues(dryToDelAll, 10);
  const seaBufStats = summarizeValues(seaClearanceBufferAll, 15);
  const dryBufStats = summarizeValues(dryClearanceBufferAll, 10);
  const r2dStats = summarizeValues(receiptToDelAll, 44);

  return {
    byKey,
    stageByKey,
    globalAvgReceiptToLoadDays: r2lStats.avgDays,
    globalAvgOceanDays: l2pStats.avgDays,
    globalAvgPortToDryPortDays: p2dStats.avgDays,
    globalAvgDryPortToDeliveryDays: d2delStats.avgDays,
    globalAvgSeaClearanceBufferDays: seaBufStats.avgDays,
    globalAvgDryClearanceBufferDays: dryBufStats.avgDays,
    globalAvgReceiptToDeliveryDays: r2dStats.avgDays,
    globalStageStats: {
      receiptToLoad: r2lStats,
      loadToPort: l2pStats,
      portToDryPort: p2dStats,
      dryPortToDelivery: d2delStats,
      receiptToDelivery: r2dStats,
    },
    globalDeliveredCount: deliveredDocs.length,
  };
}

/**
 * Predictive ETA Model + Point-by-Point Stage Trainer & ML Error Auditor:
 * 1) Learns every stage duration from Receipt Date -> Loading -> Sea Port -> Rail-Out -> Dry Port -> Clearance ETA -> Delivery
 * 2) Applies Indian Railway distance speed rule (ceil(distanceKm / 250 km/day)) + 10d ICD / 15d SeaPort clearance
 * 3) Adjusts for live Trade News disruption risk
 * 4) Audits DB dates/routes for errors & returns recommended Agent method + corrected dates when ML finds any error
 */
export function predictProperEta(
  containerDoc: any,
  histStats: IHistoricalCarrierStats,
  newsCtx: INewsFeatureContext,
  options?: {
    earliestReceiptDate?: string;
    ldbStatusType?: 'RAIL_OUT' | 'SEA_PORT' | 'PENDING' | 'NOT_FOUND';
    ldbOrgName?: string;
  }
): IEtaModelPrediction {
  const remarks = Array.isArray(containerDoc.remarks) ? containerDoc.remarks : [];
  const shippedTo = String(containerDoc.shippedTo || containerDoc.destination || '');
  const ldbData = options?.ldbStatusType ? { statusType: options.ldbStatusType, orgName: options.ldbOrgName } : undefined;
  const isRail = isRailOutDestination(shippedTo, remarks, ldbData);
  const railInfo = calculateRailTransitInfo(shippedTo, remarks, ldbData);
  const clearanceDays = isRail ? 10 : 15;
  const railTransitDays = isRail ? railInfo.railTransitDays : 0;

  const carrier = normalizeCarrierName(containerDoc.shippingLine);
  const wh = String(containerDoc.warehouse || 'UNKNOWN').toUpperCase().trim();
  const specificStats =
    histStats.byKey.get(`${carrier}|${wh}|${railInfo.seaPort}`) ||
    histStats.byKey.get(`${carrier}|${railInfo.seaPort}`) ||
    histStats.byKey.get(carrier);

  const sampleCount = specificStats?.count || 0;
  const priorWeight = 3;
  const oceanTransitDaysUsed =
    sampleCount > 0 && specificStats
      ? Math.round(
          ((specificStats.sumDays + priorWeight * histStats.globalAvgOceanDays) /
            (sampleCount + priorWeight)) *
            10
        ) / 10
      : histStats.globalAvgOceanDays;

  const r2lBucket =
    histStats.stageByKey.get(`r2l|${carrier}|${wh}`) ||
    histStats.stageByKey.get(`r2l|${wh}`) ||
    histStats.stageByKey.get(`r2l|${carrier}`) ||
    histStats.globalStageStats.receiptToLoad;
  const l2pBucket =
    histStats.stageByKey.get(`l2p|${carrier}|${wh}|${railInfo.seaPort}`) ||
    histStats.stageByKey.get(`l2p|${carrier}|${railInfo.seaPort}`) ||
    histStats.stageByKey.get(`l2p|${carrier}`) ||
    histStats.globalStageStats.loadToPort;
  const p2dBucket =
    histStats.stageByKey.get(`p2d|${railInfo.seaPort}|${railInfo.dryPort}`) ||
    histStats.stageByKey.get(`p2d|${railInfo.seaPort}`) ||
    histStats.globalStageStats.portToDryPort;
  const d2delBucket =
    histStats.stageByKey.get(`d2del|${railInfo.dryPort}`) ||
    histStats.stageByKey.get(`d2del|${carrier}|${railInfo.seaPort}`) ||
    histStats.globalStageStats.dryPortToDelivery;

  const earliestReceiptYmd = toYmdFlexible(options?.earliestReceiptDate || containerDoc.earliestReceiptDate);
  const rawLoadDate = toYmdFlexible(containerDoc.loadingDate) || toYmdFlexible(containerDoc.startDate);
  const fallbackCreatedYmd = toYmdFlexible(containerDoc.allottedActualAt || containerDoc.createdAt);
  const loadDate = rawLoadDate || (fallbackCreatedYmd ? addFilingBufferDays(fallbackCreatedYmd, -2) : '');
  const confirmedPortDate =
    toYmdFlexible(containerDoc.portDate) || toYmdFlexible(containerDoc.rawEta);
  const storedDestDate = toYmdFlexible(containerDoc.destinationDate);
  const storedEta = toYmdFlexible(containerDoc.eta);
  const deliveryYmd = toYmdFlexible(containerDoc.deliveryDate);

  const modelFactors: string[] = [];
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
    const calc = calculateContainerEtaDates(estimatedPortDate, isRail, undefined, shippedTo, remarks, ldbData);
    baseDestDate = calc.destinationDate;
    baseEta = calc.eta;
  }

  const todayStr = getIstDateString();
  const isAtOrNearPort = Boolean(confirmedPortDate && confirmedPortDate <= addFilingBufferDays(todayStr, 3));
  const effectiveNewsAdj = isAtOrNearPort
    ? (newsCtx.hasCustomsNews || newsCtx.hasCongestionNews ? Math.min(2, newsCtx.newsDelayAdjustmentDays) : 0)
    : newsCtx.newsDelayAdjustmentDays;

  // Learned ML clearance/delivery buffer days after Sea Port (!isRail) or Dry Port (isRail):
  // Empirically shrink carrier/port-specific clearance avg toward user prior (15d Sea / 10d Dry) + news risk
  const seaBufBucket =
    histStats.stageByKey.get(`buf|sea_port_final|${carrier}`) ||
    histStats.stageByKey.get(`buf|sea_port_final`);
  const dryBufBucket =
    histStats.stageByKey.get(`buf|dry_port_final|${railInfo.dryPort}`) ||
    histStats.stageByKey.get(`buf|dry_port_final|${carrier}`) ||
    histStats.stageByKey.get(`buf|dry_port_final`);
  const rawRouteBucket = isRail ? dryBufBucket : seaBufBucket;
  const priorBufferDays = clearanceDays; // MY ETA buffer: 15d Sea Port final, 10d Dry Port final
  const mlLearnedBaseBuffer =
    rawRouteBucket && rawRouteBucket.count > 0
      ? Math.round((rawRouteBucket.sumDays + 3 * priorBufferDays) / (rawRouteBucket.count + 3))
      : Math.round(isRail ? histStats.globalAvgDryClearanceBufferDays : histStats.globalAvgSeaClearanceBufferDays);
  const mlEstimatedBufferDays = Math.max(
    isRail ? 3 : 5,
    Math.min(isRail ? 25 : 30, mlLearnedBaseBuffer + effectiveNewsAdj)
  );

  // Explicit MY ETA vs ML ETA on the resolved Sea Port (!isRail) / Dry Port (isRail) anchor
  const effectiveAnchorPort = estimatedPortDate || (mlPredictedPortDate !== 'Pending' ? mlPredictedPortDate : '');
  const anchorDryForFormula = storedDestDate || (baseDestDate !== 'Pending' ? baseDestDate : '');
  const myEta = isRail
    ? (anchorDryForFormula ? addFilingBufferDays(anchorDryForFormula, 10) : baseEta)
    : (effectiveAnchorPort ? addFilingBufferDays(effectiveAnchorPort, 15) : baseEta);
  const mlEtaFromAnchor = isRail
    ? (anchorDryForFormula ? addFilingBufferDays(anchorDryForFormula, mlEstimatedBufferDays) : 'Pending')
    : (effectiveAnchorPort ? addFilingBufferDays(effectiveAnchorPort, mlEstimatedBufferDays) : 'Pending');

  const mlPredDestFromOcean =
    mlPredictedPortDate && mlPredictedPortDate !== 'Pending'
      ? calculateContainerEtaDates(mlPredictedPortDate, isRail, undefined, shippedTo, remarks, ldbData).destinationDate
      : baseDestDate;
  const modelPredictedEta =
    mlEtaFromAnchor !== 'Pending'
      ? mlEtaFromAnchor
      : mlPredictedPortDate && mlPredictedPortDate !== 'Pending'
      ? addFilingBufferDays(isRail ? mlPredDestFromOcean : mlPredictedPortDate, mlEstimatedBufferDays)
      : 'Pending';

  // Point-by-Point Next-Step Timestamps & Durations
  const step1ReceiptToLoadDays =
    earliestReceiptYmd && loadDate ? diffDaysYmd(loadDate, earliestReceiptYmd) : Math.round(r2lBucket.avgDays);
  const step2LoadToPortDays =
    loadDate && (confirmedPortDate || mlPredictedPortDate !== 'Pending')
      ? (diffDaysYmd(confirmedPortDate || mlPredictedPortDate, loadDate) ?? mlOceanDaysRounded)
      : mlOceanDaysRounded;
  const step3PortToRailDays = isRail ? Math.min(3, Math.max(1, Math.round(railTransitDays * 0.4))) : 0;
  const step4RailToDryPortDays = isRail ? Math.max(1, railTransitDays - step3PortToRailDays) : 0;
  const step5DryPortToEtaDays = clearanceDays;
  const step6EtaToDeliveryDays = Math.max(0, Math.round(d2delBucket.avgDays - clearanceDays));

  const effectivePortForSteps = confirmedPortDate || (mlPredictedPortDate !== 'Pending' ? mlPredictedPortDate : '');
  const predictedRailOutDate =
    isRail && effectivePortForSteps ? addFilingBufferDays(effectivePortForSteps, step3PortToRailDays) : '';
  const effectiveDestForSteps =
    storedDestDate ||
    (baseDestDate !== 'Pending' ? baseDestDate : '') ||
    (mlPredictedPortDate !== 'Pending'
      ? calculateContainerEtaDates(mlPredictedPortDate, isRail, undefined, shippedTo, remarks, ldbData).destinationDate
      : '');
  const effectiveEtaForSteps = storedEta || (modelPredictedEta !== 'Pending' ? modelPredictedEta : baseEta);
  const predictedDeliveryDate =
    deliveryYmd ||
    (effectiveEtaForSteps && effectiveEtaForSteps !== 'Pending'
      ? addFilingBufferDays(effectiveEtaForSteps, step6EtaToDeliveryDays)
      : '');

  const overallReceiptToDeliveryDays =
    earliestReceiptYmd && predictedDeliveryDate
      ? diffDaysYmd(predictedDeliveryDate, earliestReceiptYmd)
      : (step1ReceiptToLoadDays ?? 0) + step2LoadToPortDays + (isRail ? railTransitDays : 0) + clearanceDays + step6EtaToDeliveryDays;

  const stageBreakdown: IStageStepPrediction[] = [
    {
      step: 1,
      key: 'receipt_to_load',
      fromLabel: 'Warehouse Receipt',
      toLabel: 'Container Loading',
      fromDate: earliestReceiptYmd || '—',
      toDate: loadDate || 'Pending',
      expectedDays: step1ReceiptToLoadDays ?? Math.round(r2lBucket.avgDays),
      errorMarginDays: r2lBucket.maeDays,
      historicalSampleCount: r2lBucket.count,
      source: earliestReceiptYmd && loadDate ? 'actual' : 'ml_learned',
    },
    {
      step: 2,
      key: 'load_to_port',
      fromLabel: 'Loading Departure',
      toLabel: `Sea Port (${railInfo.seaPort})`,
      fromDate: loadDate || '—',
      toDate: confirmedPortDate || mlPredictedPortDate,
      expectedDays: step2LoadToPortDays,
      errorMarginDays: l2pBucket.maeDays,
      historicalSampleCount: l2pBucket.count,
      source: confirmedPortDate ? 'actual' : 'ml_learned',
    },
    ...(isRail
      ? [
          {
            step: 3,
            key: 'port_to_rail',
            fromLabel: `Sea Port (${railInfo.seaPort})`,
            toLabel: 'CONCOR Rail Rake Out',
            fromDate: effectivePortForSteps || 'Pending',
            toDate: predictedRailOutDate || 'Pending',
            expectedDays: step3PortToRailDays,
            errorMarginDays: p2dBucket.maeDays,
            historicalSampleCount: p2dBucket.count,
            source: 'distance_rule' as const,
          },
          {
            step: 4,
            key: 'rail_to_dry_port',
            fromLabel: 'Rail Transit',
            toLabel: `Dry Port (${railInfo.dryPort})`,
            fromDate: predictedRailOutDate || 'Pending',
            toDate: effectiveDestForSteps || 'Pending',
            expectedDays: step4RailToDryPortDays,
            errorMarginDays: p2dBucket.maeDays,
            historicalSampleCount: p2dBucket.count,
            source: storedDestDate && storedDestDate <= todayStr ? ('actual' as const) : ('distance_rule' as const),
          },
        ]
      : []),
    {
      step: isRail ? 5 : 3,
      key: 'port_to_clearance_eta',
      fromLabel: isRail ? `Dry Port (${railInfo.dryPort})` : `Sea Port (${railInfo.seaPort})`,
      toLabel: 'Clearance Ready ETA',
      fromDate: effectiveDestForSteps || effectivePortForSteps || 'Pending',
      toDate: effectiveEtaForSteps || 'Pending',
      expectedDays: step5DryPortToEtaDays,
      errorMarginDays: d2delBucket.maeDays,
      historicalSampleCount: d2delBucket.count,
      source: 'distance_rule',
    },
    {
      step: isRail ? 6 : 4,
      key: 'clearance_to_delivery',
      fromLabel: 'Clearance Ready ETA',
      toLabel: 'Final Delivery',
      fromDate: effectiveEtaForSteps || 'Pending',
      toDate: predictedDeliveryDate || 'Pending',
      expectedDays: step6EtaToDeliveryDays,
      errorMarginDays: d2delBucket.maeDays,
      historicalSampleCount: d2delBucket.count,
      source: deliveryYmd ? 'actual' : 'ml_learned',
    },
  ];

  // ── ML ERROR DETECTION & AGENT METHOD AUTO-CORRECTION ─────────────────────
  const mlErrors: string[] = [];
  let mlRecommendedMethod = 'STANDARD_RULE_MATCHED';
  let mlCorrectedPortDate = confirmedPortDate || (mlPredictedPortDate !== 'Pending' ? mlPredictedPortDate : '');
  let mlCorrectedDestDate = baseDestDate !== 'Pending' ? baseDestDate : '';
  let mlCorrectedEta = baseEta !== 'Pending' ? baseEta : '';

  const isDeliv = Boolean(containerDoc.isDelivered || deliveryYmd);

  // Error Check 1: Loading Date vs Port Date / Receipts sanity
  const actualOcean = loadDate && confirmedPortDate ? diffDaysYmd(confirmedPortDate, loadDate) : null;
  if (actualOcean !== null && (actualOcean < 10 || actualOcean > 55)) {
    mlErrors.push(
      `Ocean transit anomaly (${actualOcean}d from load ${loadDate} to port ${confirmedPortDate}; expected 10-55d).`
    );
    if (mlPredictedPortDate && mlPredictedPortDate !== 'Pending') {
      mlCorrectedPortDate = mlPredictedPortDate;
      const rec = calculateContainerEtaDates(mlPredictedPortDate, isRail, undefined, shippedTo, remarks, ldbData);
      mlCorrectedDestDate = rec.destinationDate;
      mlCorrectedEta = effectiveNewsAdj > 0 ? addFilingBufferDays(rec.eta, effectiveNewsAdj) : rec.eta;
      mlRecommendedMethod = 'ML_HISTORICAL_OCEAN_BASELINE';
    }
  } else if (!confirmedPortDate && mlPredictedPortDate !== 'Pending') {
    mlErrors.push('Missing Sea Port Date in DB; ML inferred Sea Port Date from carrier/warehouse baseline.');
    mlCorrectedPortDate = mlPredictedPortDate;
    const rec = calculateContainerEtaDates(mlPredictedPortDate, isRail, undefined, shippedTo, remarks, ldbData);
    mlCorrectedDestDate = rec.destinationDate;
    mlCorrectedEta = effectiveNewsAdj > 0 ? addFilingBufferDays(rec.eta, effectiveNewsAdj) : rec.eta;
    mlRecommendedMethod = 'ML_HISTORICAL_OCEAN_BASELINE';
  }

  // Error Check 2: Delivery date before Port Date
  if (deliveryYmd && confirmedPortDate && deliveryYmd < confirmedPortDate) {
    mlErrors.push(`Delivery date (${deliveryYmd}) is earlier than Port Date (${confirmedPortDate}).`);
    if (mlRecommendedMethod === 'STANDARD_RULE_MATCHED') {
      mlRecommendedMethod = 'DELIVERY_PORT_SEQUENCE_AUDIT';
    }
  }

  // Error Check 3: Loading date earlier than earliest receipt by > 14 days
  if (earliestReceiptYmd && loadDate) {
    const r2l = diffDaysYmd(loadDate, earliestReceiptYmd);
    if (r2l !== null && r2l < -14) {
      mlErrors.push(`Loading date (${loadDate}) is ${Math.abs(r2l)}d before earliest warehouse receipt (${earliestReceiptYmd}).`);
    }
  }

  // Error Check 4: Route Buffer Mismatch (DB ETA vs Route-Rule ETA)
  if (!isDeliv && mlCorrectedPortDate && mlCorrectedPortDate !== 'Pending') {
    const expectedFromPort = calculateContainerEtaDates(
      mlCorrectedPortDate,
      isRail,
      storedDestDate && storedDestDate <= todayStr ? storedDestDate : undefined,
      shippedTo,
      remarks,
      ldbData
    );
    if (storedEta && expectedFromPort.eta !== 'Pending') {
      const ruleDiff = diffDaysYmd(storedEta, expectedFromPort.eta);
      if (ruleDiff !== null && Math.abs(ruleDiff) >= 3) {
        mlErrors.push(
          `DB ETA (${storedEta}) deviates by ${ruleDiff > 0 ? `+${ruleDiff}` : ruleDiff}d from route formula (${expectedFromPort.eta}).`
        );
        if (mlRecommendedMethod === 'STANDARD_RULE_MATCHED') {
          mlRecommendedMethod = 'ROUTE_RULE_RECALIBRATION';
          mlCorrectedDestDate = expectedFromPort.destinationDate;
          mlCorrectedEta = expectedFromPort.eta;
        }
      }
    }
  }

  // Error Check 5: Stale past ETA while container is still In Transit
  if (!isDeliv && storedEta && storedEta < todayStr) {
    mlErrors.push(`Container still active (not delivered) but DB ETA (${storedEta}) is already past.`);
    if (mlRecommendedMethod === 'STANDARD_RULE_MATCHED') {
      mlRecommendedMethod = 'DRIFT_RECALIBRATION';
      const rolledDest = addFilingBufferDays(todayStr, isRail ? 2 : 0);
      mlCorrectedDestDate = rolledDest;
      mlCorrectedEta = addFilingBufferDays(rolledDest, clearanceDays);
    }
  }

  // Error Check 6: LDB shows RAIL_OUT at inland ICD while DB destinationDate is still in future
  if (!isDeliv && options?.ldbStatusType === 'RAIL_OUT' && storedDestDate && storedDestDate > addFilingBufferDays(todayStr, 1)) {
    mlErrors.push(`LDB confirms container already railed out (${options.ldbOrgName || 'ICD'}), while DB Dry Port date is future (${storedDestDate}).`);
    if (mlRecommendedMethod === 'STANDARD_RULE_MATCHED') {
      mlRecommendedMethod = 'ANCHOR_ACTUAL_LDB_ICD';
      mlCorrectedDestDate = todayStr;
      mlCorrectedEta = addFilingBufferDays(todayStr, 10);
    }
  }

  if (isRail) {
    modelFactors.push(
      `Rail (${railInfo.seaPort} -> ${railInfo.dryPort}: ${railInfo.distanceKm} km @ 250 km/d = ${railTransitDays}d) + 10d ICD clearance`
    );
  } else {
    modelFactors.push(`Sea Port Final (${railInfo.seaPort}) + 15d clearance`);
  }
  modelFactors.push(
    `Point-by-Point Avg: Receipt->Load ${r2lBucket.avgDays}d (±${r2lBucket.maeDays}d) | Load->Port ${l2pBucket.avgDays}d (±${l2pBucket.maeDays}d) | Clearance->Deliv ${d2delBucket.avgDays}d (±${d2delBucket.maeDays}d)`
  );
  if (effectiveNewsAdj > 0) {
    modelFactors.push(`News Risk Score ${newsCtx.newsRiskScore}/100 (+${effectiveNewsAdj}d buffer)`);
  }
  if (mlErrors.length > 0) {
    modelFactors.push(`ML Audit Alert (${mlRecommendedMethod}): ${mlErrors[0]}`);
  }

  const totalDays = diffDaysYmd(modelPredictedEta, loadDate);
  let confidence = 0.65;
  if (confirmedPortDate) confidence += 0.15;
  if (sampleCount >= 3) confidence += 0.1;
  if (newsCtx.newsRiskScore >= 60) confidence -= 0.08;
  if (mlErrors.length > 0) confidence -= 0.06;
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

  const mlExtraBufferDays = effectiveNewsAdj;
  const pairwiseIntervals = computeDynamicTimestampPermutations(containerDoc, histStats, earliestReceiptYmd);

  for (const p of pairwiseIntervals) {
    if (p.isErrorFlagged && p.pairErrorReason && !mlErrors.includes(p.pairErrorReason) && mlErrors.length < 6) {
      mlErrors.push(`Pairwise ML anomaly: ${p.pairErrorReason}`);
    }
  }

  return {
    baseEta,
    myEta: myEta || 'Pending',
    mlEtaFromAnchor: mlEtaFromAnchor || 'Pending',
    myClearanceBufferDays: clearanceDays,
    mlEstimatedBufferDays,
    mlPredictedPortDate,
    modelPredictedEta,
    estimatedDestinationDate: baseDestDate,
    predictedRailOutDate,
    predictedDeliveryDate,
    seaPortKey: railInfo.seaPort,
    dryPortKey: isRail ? railInfo.dryPort : 'SEA_PORT_FINAL',
    railDistanceKm: isRail ? railInfo.distanceKm : 0,
    railTransitDays,
    clearanceDays,
    oceanTransitDaysUsed,
    step1ReceiptToLoadDays,
    step2LoadToPortDays,
    step3PortToRailDays,
    step4RailToDryPortDays,
    step5DryPortToEtaDays,
    step6EtaToDeliveryDays,
    overallReceiptToDeliveryDays,
    stageBreakdown,
    historicalSampleCount: sampleCount,
    modelPredictedTotalDays: totalDays,
    modelConfidence: confidence,
    newsRiskScore: newsCtx.newsRiskScore,
    modelMethod: 'Point-by-Point Empirical Bayesian + Distance Rail + News Risk + Error Audit',
    transportMode,
    currentTransportMode,
    transportModeTransitions,
    modelFactors,
    mlErrorDetected: mlErrors.length > 0,
    mlErrors,
    mlRecommendedMethod,
    mlCorrectedPortDate,
    mlCorrectedDestDate,
    mlCorrectedEta,
    mlExtraBufferDays,
    pairwiseIntervals,
  };
}

/**
 * Records/upserts daily point-by-point feature snapshots (Receipt Date, Loading Time, Port, Rail, Dry Port, ETA, Delivery, News, ML Error Audit)
 * for all active In-Transit containers, and backfills ground-truth labels & per-step errors on delivered ones.
 */
export async function recordDailyEtaTrainingSnapshots(options?: {
  snapshotDate?: string;
  recordedSource?: string;
}): Promise<{
  snapshotDate: string;
  activeTrackedCount: number;
  upsertedCount: number;
  labeledDeliveredCount: number;
  mlErrorCount: number;
  newsRiskScore: number;
  trainedStageMetrics: IHistoricalCarrierStats['globalStageStats'];
}> {
  await connectToDatabase();
  const snapshotDate = options?.snapshotDate || getIstDateString();
  const recordedSource = options?.recordedSource || 'auto_recorder';

  const [newsCtx, histStats, activeContainers, deliveredContainers, activeShipments] = await Promise.all([
    buildNewsFeatureContext(14),
    buildHistoricalCarrierStats(),
    Container.find({ isDelivered: { $ne: true } }).lean(),
    Container.find({ isDelivered: true, deliveryDate: { $exists: true, $ne: '' } })
      .select('container deliveryDate loadingDate startDate portDate rawEta destinationDate')
      .lean(),
    Shipment.find({ isDelivered: { $ne: true }, date: { $exists: true, $ne: '' } })
      .select('container date')
      .lean(),
  ]);

  const earliestReceiptMap = new Map<string, string>();
  for (const s of activeShipments as any[]) {
    const alias = String(s.container || '').trim().toUpperCase();
    const rec = toYmdFlexible(s.date);
    if (!alias || !rec || rec < '2020-01-01') continue;
    const prev = earliestReceiptMap.get(alias);
    if (!prev || rec < prev) earliestReceiptMap.set(alias, rec);
  }

  let upsertedCount = 0;
  let mlErrorCount = 0;
  for (const c of activeContainers as any[]) {
    const loadDateStr = toYmdFlexible(c.loadingDate || c.startDate);
    const loadDateObj = parseReceiptDate(loadDateStr);
    const loadingDayOfWeek = loadDateObj && !isNaN(loadDateObj.getTime()) ? loadDateObj.getUTCDay() : null;
    const loadingMonth = loadDateObj && !isNaN(loadDateObj.getTime()) ? loadDateObj.getUTCMonth() + 1 : null;
    const daysSinceLoading = loadDateStr ? diffDaysYmd(snapshotDate, loadDateStr) : null;
    const earliestReceiptDate = earliestReceiptMap.get(String(c.container || '').trim().toUpperCase()) || '';

    const remarks = Array.isArray(c.remarks) ? c.remarks : [];
    const prediction = predictProperEta(c, histStats, newsCtx, { earliestReceiptDate });
    if (prediction.mlErrorDetected) mlErrorCount++;

    const portRefYmd = toYmdFlexible(c.portDate || c.rawEta);
    const delivRefYmd = toYmdFlexible(c.deliveryDate);
    const remarkTimelineOffsets = remarks
      .map((r: any) => {
        const rDate = toYmdFlexible(r?.date);
        if (!rDate) return null;
        return {
          date: rDate,
          remark: String(r?.remarks || '').slice(0, 160),
          daysFromReceipt: earliestReceiptDate ? diffDaysYmd(rDate, earliestReceiptDate) : null,
          daysFromLoading: loadDateStr ? diffDaysYmd(rDate, loadDateStr) : null,
          daysFromPort: portRefYmd ? diffDaysYmd(rDate, portRefYmd) : null,
          daysToDelivery: delivRefYmd ? diffDaysYmd(delivRefYmd, rDate) : null,
        };
      })
      .filter(Boolean)
      .slice(-25);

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
          earliestReceiptDate,
          loadingDate: loadDateStr,
          loadingDayOfWeek,
          loadingMonth,
          daysSinceLoading,
          rawEta: c.rawEta || '',
          portDate: c.portDate || '',
          railOutDate: prediction.predictedRailOutDate || '',
          estimatedDestinationDate:
            c.destinationDate && c.destinationDate !== 'Pending' && c.destinationDate !== 'N/A'
              ? c.destinationDate
              : prediction.estimatedDestinationDate,
          predictedEta:
            c.eta && c.eta !== 'Pending' && c.eta !== 'N/A' ? c.eta : prediction.baseEta,
          previousEta: c.previousEta || '',
          railTransitDays: prediction.railTransitDays,
          clearanceDays: prediction.clearanceDays,
          step1ReceiptToLoadDays: prediction.step1ReceiptToLoadDays,
          step2LoadToPortDays: prediction.step2LoadToPortDays,
          step3PortToRailDays: prediction.step3PortToRailDays,
          step4RailToDryPortDays: prediction.step4RailToDryPortDays,
          step5DryPortToEtaDays: prediction.step5DryPortToEtaDays,
          step6EtaToDeliveryDays: prediction.step6EtaToDeliveryDays,
          predictedRailOutDate: prediction.predictedRailOutDate,
          predictedDeliveryDate: prediction.predictedDeliveryDate,
          oceanTransitDaysUsed: prediction.oceanTransitDaysUsed,
          historicalSampleCount: prediction.historicalSampleCount,
          modelPredictedEta: prediction.modelPredictedEta,
          modelPredictedTotalDays: prediction.modelPredictedTotalDays,
          modelConfidence: prediction.modelConfidence,
          modelFactors: prediction.modelFactors,
          mlErrorsDetected: prediction.mlErrorDetected,
          mlErrorReasons: prediction.mlErrors,
          mlRecommendedMethod: prediction.mlRecommendedMethod,
          etaMethodUsed: prediction.modelMethod,
          remarkTimelineOffsets,
          pairwiseMilestoneIntervals: prediction.pairwiseIntervals,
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
    const delDate = toYmdFlexible(d.deliveryDate);
    if (!delDate) continue;
    const openSnaps: any[] = await EtaTrainingSnapshot.find({
      container: d.container,
      isDelivered: false,
    }).lean();

    for (const s of openSnaps) {
      const loadDt = toYmdFlexible(s.loadingDate || d.loadingDate || d.startDate);
      const portDt = toYmdFlexible(d.portDate || d.rawEta || s.portDate || s.rawEta);
      const dryDt = toYmdFlexible(d.destinationDate || s.estimatedDestinationDate);
      const actualTotal = diffDaysYmd(delDate, loadDt);
      const actualPortToDry = diffDaysYmd(dryDt, portDt);
      const actualDryToDel = diffDaysYmd(delDate, dryDt || portDt);
      const etaErr = diffDaysYmd(delDate, s.modelPredictedEta !== 'Pending' ? s.modelPredictedEta : s.predictedEta);
      await EtaTrainingSnapshot.updateOne(
        { _id: s._id },
        {
          $set: {
            isDelivered: true,
            containerStatus: 'Delivered',
            actualDryPortDate: dryDt || '',
            actualDeliveryDate: delDate,
            actualTotalTransitDays: actualTotal,
            actualPortToDryPortDays: actualPortToDry,
            actualDryPortToDeliveryDays: actualDryToDel,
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
    mlErrorCount,
    newsRiskScore: newsCtx.newsRiskScore,
    trainedStageMetrics: histStats.globalStageStats,
  };
}
