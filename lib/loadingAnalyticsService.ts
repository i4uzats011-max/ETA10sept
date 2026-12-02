import fs from 'fs';
import path from 'path';
import Container from '@/models/Container';
import Shipment from '@/models/Shipment';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import EtaTrainingSnapshot from '@/models/EtaTrainingSnapshot';
import LoadingPlanPrediction from '@/models/LoadingPlanPrediction';
import ApiUsageLog from '@/models/ApiUsageLog';
import AiCommodityBisCache from '@/models/AiCommodityBisCache';
import { parseMetricNumber } from '@/lib/metricUtils';
import { computeContainerStatus } from '@/lib/containerStatus';
import { canonicalizeMlWarehouseName, evaluateItemCustomsRisk, resolveWarehouseGroup } from '@/lib/customsRulesEngine';
import { buildEnrichedUnloadedStock } from '@/lib/loadingPlanMlEngine';

export type RiskTierKey = 'veryRisky' | 'risky' | 'normal' | 'safe';

export interface TierMetricCell {
  cbm: number;
  cartons: number;
  weightKg: number;
  entries: number;
}

export interface TierBucket {
  veryRisky: TierMetricCell;
  risky: TierMetricCell;
  normal: TierMetricCell;
  safe: TierMetricCell;
  totalCbm: number;
  totalCartons: number;
  totalWeightKg: number;
  totalEntries: number;
}

export const DURATION_BANDS = [
  { label: '0-5d', min: 0, max: 5 },
  { label: '6-10d', min: 6, max: 10 },
  { label: '11-15d', min: 11, max: 15 },
  { label: '16-20d', min: 16, max: 20 },
  { label: '21-30d', min: 21, max: 30 },
  { label: '31-45d', min: 31, max: 45 },
  { label: '46+d', min: 46, max: 999 },
] as const;

export const FIFO_AGING_BANDS = [
  { label: '0-7d', min: 0, max: 7 },
  { label: '8-15d', min: 8, max: 15 },
  { label: '16-30d', min: 16, max: 30 },
  { label: '31-60d', min: 31, max: 60 },
  { label: '60+d', min: 61, max: 9999 },
] as const;

export function classifyFourRiskTier(riskScore: number, cargoType: string, riskLevel: string): RiskTierKey {
  const lvl = String(riskLevel || '').toUpperCase();
  const cType = String(cargoType || '').toLowerCase();
  if (lvl === 'CRITICAL' || cType === 'battery' || cType === 'copy' || riskScore >= 80) return 'veryRisky';
  if (lvl === 'HIGH' || cType === 'custom' || riskScore >= 55) return 'risky';
  if (lvl === 'MEDIUM' || riskScore >= 25) return 'normal';
  return 'safe';
}

export function makeTierBucket(): TierBucket {
  return {
    veryRisky: { cbm: 0, cartons: 0, weightKg: 0, entries: 0 },
    risky: { cbm: 0, cartons: 0, weightKg: 0, entries: 0 },
    normal: { cbm: 0, cartons: 0, weightKg: 0, entries: 0 },
    safe: { cbm: 0, cartons: 0, weightKg: 0, entries: 0 },
    totalCbm: 0,
    totalCartons: 0,
    totalWeightKg: 0,
    totalEntries: 0,
  };
}

export function addTierMetrics(bucket: TierBucket, tier: RiskTierKey, cbm: number, ctn: number, wt: number) {
  bucket[tier].cbm += cbm;
  bucket[tier].cartons += ctn;
  bucket[tier].weightKg += wt;
  bucket[tier].entries += 1;
  bucket.totalCbm += cbm;
  bucket.totalCartons += ctn;
  bucket.totalWeightKg += wt;
  bucket.totalEntries += 1;
}

export function formatTierPercentages(bucket: TierBucket) {
  const pct = (part: number, tot: number) => (tot > 0 ? Math.round((part / tot) * 1000) / 10 : 0);
  const cbmPct = {
    veryRiskyPct: pct(bucket.veryRisky.cbm, bucket.totalCbm),
    riskyPct: pct(bucket.risky.cbm, bucket.totalCbm),
    normalPct: pct(bucket.normal.cbm, bucket.totalCbm),
    safePct: pct(bucket.safe.cbm, bucket.totalCbm),
    combinedRiskPct: pct(bucket.veryRisky.cbm + bucket.risky.cbm, bucket.totalCbm),
  };
  const cartonsPct = {
    veryRiskyPct: pct(bucket.veryRisky.cartons, bucket.totalCartons),
    riskyPct: pct(bucket.risky.cartons, bucket.totalCartons),
    normalPct: pct(bucket.normal.cartons, bucket.totalCartons),
    safePct: pct(bucket.safe.cartons, bucket.totalCartons),
    combinedRiskPct: pct(bucket.veryRisky.cartons + bucket.risky.cartons, bucket.totalCartons),
  };
  const weightPct = {
    veryRiskyPct: pct(bucket.veryRisky.weightKg, bucket.totalWeightKg),
    riskyPct: pct(bucket.risky.weightKg, bucket.totalWeightKg),
    normalPct: pct(bucket.normal.weightKg, bucket.totalWeightKg),
    safePct: pct(bucket.safe.weightKg, bucket.totalWeightKg),
    combinedRiskPct: pct(bucket.veryRisky.weightKg + bucket.risky.weightKg, bucket.totalWeightKg),
  };
  const mixPct = {
    veryRiskyPct: Math.round(((cbmPct.veryRiskyPct + cartonsPct.veryRiskyPct + weightPct.veryRiskyPct) / 3) * 10) / 10,
    riskyPct: Math.round(((cbmPct.riskyPct + cartonsPct.riskyPct + weightPct.riskyPct) / 3) * 10) / 10,
    normalPct: Math.round(((cbmPct.normalPct + cartonsPct.normalPct + weightPct.normalPct) / 3) * 10) / 10,
    safePct: Math.round(((cbmPct.safePct + cartonsPct.safePct + weightPct.safePct) / 3) * 10) / 10,
    combinedRiskPct: Math.round(((cbmPct.combinedRiskPct + cartonsPct.combinedRiskPct + weightPct.combinedRiskPct) / 3) * 10) / 10,
  };

  return {
    totalCbm: Math.round(bucket.totalCbm * 100) / 100,
    totalCartons: Math.round(bucket.totalCartons),
    totalWeightKg: Math.round(bucket.totalWeightKg),
    totalItems: bucket.totalEntries,
    cbm: {
      veryRisky: Math.round(bucket.veryRisky.cbm * 100) / 100,
      risky: Math.round(bucket.risky.cbm * 100) / 100,
      normal: Math.round(bucket.normal.cbm * 100) / 100,
      safe: Math.round(bucket.safe.cbm * 100) / 100,
      ...cbmPct,
    },
    cartons: {
      veryRisky: bucket.veryRisky.cartons,
      risky: bucket.risky.cartons,
      normal: bucket.normal.cartons,
      safe: bucket.safe.cartons,
      ...cartonsPct,
    },
    weight: {
      veryRisky: Math.round(bucket.veryRisky.weightKg),
      risky: Math.round(bucket.risky.weightKg),
      normal: Math.round(bucket.normal.weightKg),
      safe: Math.round(bucket.safe.weightKg),
      ...weightPct,
    },
    mix: mixPct,
  };
}

function calcSummaryStats(values: number[], decimals = 1, binStep = 1) {
  if (!values.length) {
    return {
      count: 0,
      avg: 0,
      median: 0,
      stdDev: 0,
      min: 0,
      minCount: 0,
      mostFrequent: 0,
      mostFrequentCount: 0,
      max: 0,
      maxCount: 0,
    };
  }
  const factor = Math.pow(10, decimals);
  const round = (n: number) => Math.round(n * factor) / factor;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance =
    values.length > 1 ? values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length : 0;
  const stdDev = Math.sqrt(variance);
  const min = sorted[0];
  const max = sorted[sorted.length - 1];
  const binCounts = new Map<number, number>();
  for (const v of values) {
    const binned = binStep > 0 ? Math.round(v / binStep) * binStep : round(v);
    binCounts.set(binned, (binCounts.get(binned) || 0) + 1);
  }
  let mostFrequent = values[0];
  let mostFrequentCount = 0;
  for (const [val, cnt] of binCounts.entries()) {
    if (cnt > mostFrequentCount) {
      mostFrequentCount = cnt;
      mostFrequent = val;
    }
  }
  // Tolerance for float min/max matching (e.g. 0.5 for CBM / integers)
  const tol = decimals === 0 ? 0 : 1 / factor;
  const minCount = values.filter((v) => Math.abs(v - min) <= tol).length;
  const maxCount = values.filter((v) => Math.abs(v - max) <= tol).length;
  return {
    count: values.length,
    avg: round(mean),
    median: round(median),
    stdDev: round(stdDev),
    min: round(min),
    minCount,
    mostFrequent: round(mostFrequent),
    mostFrequentCount,
    max: round(max),
    maxCount,
  };
}

/**
 * Computes real historical averages, standard deviations, minimum values, min counts,
 * warehouse-wise breakdowns, fast-moving customer averages, and operational alerts
 * used both to default ML prediction parameters and power live analytics.
 */
export async function computeHistoricalParamBenchmarks(modelState: any) {
  const containers = await Container.find({})
    .sort({ loadingDate: -1, createdAt: -1 })
    .limit(200)
    .select('container warehouse loadingDate startDate totalVolume totalWeight totalQuantity shipmentCount isDelivered planStatus')
    .lean();

  const aliases = (containers as any[]).map((c) => c.container).filter(Boolean);
  const ships = aliases.length
    ? await Shipment.find({ container: { $in: aliases } })
        .select('container receipt warehouse date loadingDate quantity weight volume commodity english chinese type packaging mainMarka subMarka notes remarks isLabblerGoods')
        .lean()
    : [];

  const shipsByCont = new Map<string, any[]>();
  for (const s of ships as any[]) {
    const k = String(s.container || '').trim().toUpperCase();
    if (!shipsByCont.has(k)) shipsByCont.set(k, []);
    shipsByCont.get(k)!.push(s);
  }

  const allCbm: number[] = [];
  const allWeightKg: number[] = [];
  const allSpacePct: number[] = [];
  const allWeightPct: number[] = [];
  const allDensities: number[] = [];
  const allRiskPct: number[] = [];
  const allFifoDays: number[] = [];

  const perWh: Record<
    string,
    {
      cbm: number[];
      weightKg: number[];
      spacePct: number[];
      weightPct: number[];
      density: number[];
      riskPct: number[];
      fifoDays: number[];
    }
  > = {};

  for (const c of containers as any[]) {
    const cAlias = String(c.container || '').trim().toUpperCase();
    const cShips = shipsByCont.get(cAlias) || [];
    let cbm = 0;
    let wt = 0;
    let riskyCbm = 0;

    const ldStr = String(c.loadingDate || c.startDate || '').slice(0, 10);
    const ldMs = /^\d{4}-\d{2}-\d{2}$/.test(ldStr) ? new Date(ldStr + 'T00:00:00Z').getTime() : NaN;
    const whKey = canonicalizeMlWarehouseName(c.warehouse || 'UNKNOWN') || 'UNKNOWN';
    if (!perWh[whKey]) {
      perWh[whKey] = { cbm: [], weightKg: [], spacePct: [], weightPct: [], density: [], riskPct: [], fifoDays: [] };
    }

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
      if (ev.isRisky || ev.cargoType !== 'normal') riskyCbm += v;

      const sLdStr = String(s.loadingDate || ldStr || '').slice(0, 10);
      const sLdMs = /^\d{4}-\d{2}-\d{2}$/.test(sLdStr) ? new Date(sLdStr + 'T00:00:00Z').getTime() : ldMs;
      const recStr = String(s.date || '').slice(0, 10);
      const recMs = /^\d{4}-\d{2}-\d{2}$/.test(recStr) ? new Date(recStr + 'T00:00:00Z').getTime() : NaN;
      if (!isNaN(sLdMs) && !isNaN(recMs)) {
        const diff = Math.round((sLdMs - recMs) / 86400000);
        if (diff >= 0 && diff <= 365) {
          allFifoDays.push(diff);
          const sWh = canonicalizeMlWarehouseName(s.warehouse || whKey) || whKey;
          if (!perWh[sWh]) {
            perWh[sWh] = { cbm: [], weightKg: [], spacePct: [], weightPct: [], density: [], riskPct: [], fifoDays: [] };
          }
          perWh[sWh].fifoDays.push(diff);
        }
      }
    }

    const totCbm = Math.round((cbm || parseMetricNumber(c.totalVolume)) * 100) / 100;
    const totWt = Math.round(wt || parseMetricNumber(c.totalWeight));
    // Filter realistic single 40ft container plans (matching ML trainer bounds) so multi-container outliers don't skew historical averages
    if (totCbm >= 20 && totCbm <= 76 && totWt >= 1000 && totWt <= 31000) {
      const sPct = Math.round((totCbm / 68.0) * 1000) / 10;
      const wPct = Math.round((totWt / 28000) * 1000) / 10;
      const dens = Math.round(totWt / Math.max(1, totCbm));
      const rPct = cbm > 0 ? Math.round((riskyCbm / cbm) * 1000) / 10 : 0;

      allCbm.push(totCbm);
      allWeightKg.push(totWt);
      allSpacePct.push(sPct);
      allWeightPct.push(wPct);
      allDensities.push(dens);
      allRiskPct.push(rPct);

      perWh[whKey].cbm.push(totCbm);
      perWh[whKey].weightKg.push(totWt);
      perWh[whKey].spacePct.push(sPct);
      perWh[whKey].weightPct.push(wPct);
      perWh[whKey].density.push(dens);
      perWh[whKey].riskPct.push(rPct);
    }
  }

  const cbmStats = calcSummaryStats(allCbm, 1, 1);
  const wtStats = calcSummaryStats(allWeightKg, 0, 500);
  const spacePctStats = calcSummaryStats(allSpacePct, 1, 2);
  const weightPctStats = calcSummaryStats(allWeightPct, 1, 2);
  const densityStats = calcSummaryStats(allDensities, 0, 20);
  const riskPctStats = calcSummaryStats(allRiskPct, 1, 5);
  const fifoStats = calcSummaryStats(allFifoDays, 1, 1);

  // Fast-moving customers from modelState.featureWeights.partyLoadRates
  const partyRatesRaw: Record<string, any> = modelState?.featureWeights?.partyLoadRates || {};
  const partyEntries = Object.entries(partyRatesRaw)
    .map(([party, stats]: [string, any]) => ({
      party,
      loadRatePct: Math.round(Number(stats?.loadRate || 0) * 1000) / 10,
      avgAgeDays: Math.round(Number(stats?.avgAgeDays || 0) * 10) / 10,
      sampleCount: Number(stats?.sampleCount || 0),
    }))
    .filter((p) => p.sampleCount >= 2);

  const loadRateVals = partyEntries.map((p) => p.loadRatePct);
  const partyRateStats = calcSummaryStats(loadRateVals, 1, 5);
  const topFastParties = [...partyEntries]
    .sort((a, b) => b.loadRatePct - a.loadRatePct || b.sampleCount - a.sampleCount)
    .slice(0, 6);

  const byWarehouse = Object.entries(perWh)
    .filter(([wh, d]) => wh !== 'UNKNOWN' && (d.cbm.length > 0 || d.fifoDays.length > 0))
    .map(([wh, d]) => ({
      warehouse: wh,
      containersCount: d.cbm.length,
      cbm: calcSummaryStats(d.cbm, 1, 1),
      weightKg: calcSummaryStats(d.weightKg, 0, 500),
      spaceUtilPct: calcSummaryStats(d.spacePct, 1, 2),
      weightUtilPct: calcSummaryStats(d.weightPct, 1, 2),
      weightDensity: calcSummaryStats(d.density, 0, 20),
      riskPct: calcSummaryStats(d.riskPct, 1, 5),
      fifoDays: calcSummaryStats(d.fifoDays, 1, 1),
    }))
    .sort((a, b) => b.containersCount - a.containersCount);

  // Historical recommended defaults derived from real operational averages, minimums, and most-frequent (mode) values
  const defaultSpaceUtilPct = spacePctStats.avg > 30 ? Math.max(60, Math.min(101, Math.round(spacePctStats.avg))) : 100;
  const defaultWeightUtilPct = weightPctStats.avg > 25 ? Math.max(50, Math.min(103, Math.round(weightPctStats.avg))) : 100;
  const defaultTargetCbm = Math.round(68.0 * (defaultSpaceUtilPct / 100) * 10) / 10;
  const defaultTargetWeightKg = Math.round(28000 * (defaultWeightUtilPct / 100));
  const defaultWeightDensity = densityStats.avg > 50 ? Math.round(densityStats.avg) : Math.round(defaultTargetWeightKg / Math.max(1, defaultTargetCbm));
  const defaultRiskCapRatio =
    riskPctStats.avg > 0
      ? Math.max(0.1, Math.min(0.65, Math.round((riskPctStats.avg / 100) * 20) / 20))
      : Number(modelState?.learnedConstraints?.maxRiskyCbmRatio ?? 0.3);
  const defaultSpaceWeightBalance =
    spacePctStats.avg + weightPctStats.avg > 0
      ? Math.max(0.25, Math.min(0.75, Math.round((weightPctStats.avg / (spacePctStats.avg + weightPctStats.avg)) * 20) / 20))
      : 0.5;
  const defaultFifoWeight = fifoStats.stdDev >= 5 ? 0.7 : 0.65;
  const defaultCustomerVelocityWeight =
    partyRateStats.avg > 0 ? Math.max(0.2, Math.min(0.6, Math.round((partyRateStats.avg / 200) * 20) / 20)) : 0.35;

  const minSpacePct = spacePctStats.min > 10 ? Math.max(40, Math.min(100, Math.round(spacePctStats.min))) : 60;
  const minWeightPct = weightPctStats.min > 10 ? Math.max(30, Math.min(100, Math.round(weightPctStats.min))) : 50;
  const modeSpacePct = spacePctStats.mostFrequent > 30 ? Math.max(60, Math.min(101, Math.round(spacePctStats.mostFrequent))) : defaultSpaceUtilPct;
  const modeWeightPct = weightPctStats.mostFrequent > 20 ? Math.max(50, Math.min(103, Math.round(weightPctStats.mostFrequent))) : defaultWeightUtilPct;

  const minimumDefaults = {
    spaceUtilizationPct: minSpacePct,
    weightUtilizationPct: minWeightPct,
    targetCbm: Math.round(68.0 * (minSpacePct / 100) * 10) / 10,
    targetMaxPayloadKg: Math.round(28000 * (minWeightPct / 100)),
    targetWeightDensityKgPerCbm: densityStats.min > 50 ? Math.round(densityStats.min) : 160,
    fifoWeight: 0.35,
    maxRiskyCbmRatio: Math.max(0, Math.min(0.5, Math.round((riskPctStats.min / 100) * 20) / 20)),
    customerVelocityWeight: Math.max(0, Math.min(0.5, Math.round((partyRateStats.min / 200) * 20) / 20)),
    spaceWeightBalance: 0.25,
  };

  const mostFrequentDefaults = {
    spaceUtilizationPct: modeSpacePct,
    weightUtilizationPct: modeWeightPct,
    targetCbm: Math.round(68.0 * (modeSpacePct / 100) * 10) / 10,
    targetMaxPayloadKg: Math.round(28000 * (modeWeightPct / 100)),
    targetWeightDensityKgPerCbm: densityStats.mostFrequent > 50 ? Math.round(densityStats.mostFrequent) : defaultWeightDensity,
    fifoWeight: fifoStats.mostFrequent <= 5 ? 0.8 : 0.65,
    maxRiskyCbmRatio: Math.max(0.05, Math.min(0.7, Math.round((riskPctStats.mostFrequent / 100) * 20) / 20)),
    customerVelocityWeight: Math.max(0.15, Math.min(0.85, Math.round((partyRateStats.mostFrequent / 120) * 20) / 20)),
    spaceWeightBalance:
      modeSpacePct + modeWeightPct > 0
        ? Math.max(0.2, Math.min(0.8, Math.round((modeWeightPct / (modeSpacePct + modeWeightPct)) * 20) / 20))
        : 0.5,
  };

  const medianSpacePct = spacePctStats.median > 30 ? Math.max(60, Math.min(101, Math.round(spacePctStats.median))) : defaultSpaceUtilPct;
  const medianWeightPct = weightPctStats.median > 20 ? Math.max(50, Math.min(103, Math.round(weightPctStats.median))) : defaultWeightUtilPct;
  const maxSpacePct = spacePctStats.max > 30 ? Math.max(60, Math.min(101, Math.round(spacePctStats.max))) : 100;
  const maxWeightPct = weightPctStats.max > 20 ? Math.max(50, Math.min(103, Math.round(weightPctStats.max))) : 100;

  const medianDefaults = {
    spaceUtilizationPct: medianSpacePct,
    weightUtilizationPct: medianWeightPct,
    targetCbm: Math.round(68.0 * (medianSpacePct / 100) * 10) / 10,
    targetMaxPayloadKg: Math.round(28000 * (medianWeightPct / 100)),
    targetWeightDensityKgPerCbm: densityStats.median > 50 ? Math.round(densityStats.median) : defaultWeightDensity,
    fifoWeight: 0.65,
    maxRiskyCbmRatio: Math.max(0.05, Math.min(0.65, Math.round((riskPctStats.median / 100) * 20) / 20)),
    customerVelocityWeight: partyRateStats.median > 0 ? Math.max(0.15, Math.min(0.75, Math.round((partyRateStats.median / 150) * 20) / 20)) : 0.35,
    spaceWeightBalance:
      medianSpacePct + medianWeightPct > 0
        ? Math.max(0.25, Math.min(0.75, Math.round((medianWeightPct / (medianSpacePct + medianWeightPct)) * 20) / 20))
        : 0.5,
  };

  const maxDefaults = {
    spaceUtilizationPct: maxSpacePct,
    weightUtilizationPct: maxWeightPct,
    targetCbm: Math.round(68.0 * (maxSpacePct / 100) * 10) / 10,
    targetMaxPayloadKg: Math.round(28000 * (maxWeightPct / 100)),
    targetWeightDensityKgPerCbm: densityStats.max > 50 ? Math.round(densityStats.max) : 412,
    fifoWeight: 0.95,
    maxRiskyCbmRatio: Math.max(0.25, Math.min(1.0, Math.round((riskPctStats.max / 100) * 20) / 20)),
    customerVelocityWeight: partyRateStats.max > 0 ? Math.max(0.5, Math.min(1.0, Math.round((partyRateStats.max / 100) * 20) / 20)) : 0.85,
    spaceWeightBalance: 0.75,
  };

  const alerts: string[] = [];
  if (cbmStats.count > 0) {
    alerts.push(
      `Space Avg is ${cbmStats.avg} m³ (${spacePctStats.avg}% of 68m³, σ ±${cbmStats.stdDev}m³, Min ${cbmStats.min}m³ ×${cbmStats.minCount}) | Weight Avg is ${(wtStats.avg / 1000).toFixed(1)}t (${weightPctStats.avg}% of 28t) | Weight Density Avg: ${densityStats.avg} kg/m³ (Med ${densityStats.median}, Mode ${densityStats.mostFrequent} ×${densityStats.mostFrequentCount}, 28t/68m³ Ideal = 412 kg/m³).`
    );
  }
  if (fifoStats.count > 0) {
    alerts.push(
      `FIFO Load Time Avg ${fifoStats.avg}d (σ ±${fifoStats.stdDev}d, Min ${fifoStats.min}d on ${fifoStats.minCount} receipts, Max ${fifoStats.max}d).`
    );
  }
  if (riskPctStats.count > 0) {
    alerts.push(
      `Historical Container Risk Avg ${riskPctStats.avg}% (σ ±${riskPctStats.stdDev}%, Min ${riskPctStats.min}% across ${riskPctStats.minCount} containers). Keep risk cap near ${Math.round(defaultRiskCapRatio * 100)}%.`
    );
  }
  if (topFastParties.length > 0) {
    alerts.push(
      `Fast-Moving Customer Avg Load Rate ${partyRateStats.avg}% (σ ±${partyRateStats.stdDev}%): ${topFastParties
        .slice(0, 3)
        .map((p) => `${p.party} (${p.loadRatePct}%)`)
        .join(', ')}.`
    );
  }

  return {
    containerSampleCount: cbmStats.count,
    receiptSampleCount: fifoStats.count,
    spaceAndWeight: {
      cbm: cbmStats,
      weightKg: wtStats,
      spaceUtilPct: spacePctStats,
      weightUtilPct: weightPctStats,
      weightDensity: densityStats,
      avgDensityKgPerCbm: cbmStats.avg > 0 ? Math.round(wtStats.avg / cbmStats.avg) : 0,
    },
    fifo: fifoStats,
    riskCap: riskPctStats,
    fastMovingCustomer: {
      ...partyRateStats,
      trackedPartiesCount: partyEntries.length,
      topFastParties,
    },
    byWarehouse,
    recommendedDefaults: {
      spaceUtilizationPct: defaultSpaceUtilPct,
      weightUtilizationPct: defaultWeightUtilPct,
      targetCbm: defaultTargetCbm,
      targetMaxPayloadKg: defaultTargetWeightKg,
      targetWeightDensityKgPerCbm: defaultWeightDensity,
      fifoWeight: defaultFifoWeight,
      maxRiskyCbmRatio: defaultRiskCapRatio,
      customerVelocityWeight: defaultCustomerVelocityWeight,
      spaceWeightBalance: defaultSpaceWeightBalance,
    },
    medianDefaults,
    minimumDefaults,
    mostFrequentDefaults,
    maxDefaults,
    alerts,
  };
}

/**
 * Full Analytics Payload for the Load Plan, Warehouse & ML Learning Charts Dashboard (?analytics=1).
 */
export async function buildFullLoadingAnalytics(modelState: any) {
  const [
    { candidates },
    containersList,
    predictedPlansList,
    allMatchedPredictions,
    etaSnapshots,
    deliveredContainers,
    benchmarks,
  ] = await Promise.all([
    buildEnrichedUnloadedStock(modelState),
    Container.find({})
      .sort({ loadingDate: -1, createdAt: -1 })
      .limit(90)
      .select('container containerNumber shippingLine warehouse loadingDate startDate eta actualDeliveryDate deliveryDate daysToDeliver isDelivered isFinalized planStatus status shipmentCount totalQuantity totalVolume totalWeight')
      .lean(),
    LoadingPlanPrediction.find({ status: { $nin: ['Confirmed', 'Archived'] } }).sort({ createdAt: -1 }).limit(36).lean(),
    LoadingPlanPrediction.find({
      $or: [{ status: { $in: ['Applied', 'Matched', 'Confirmed'] } }, { feedbackMatch: { $ne: null } }],
    })
      .sort({ createdAt: 1 })
      .limit(100)
      .lean(),
    EtaTrainingSnapshot.find({})
      .sort({ snapshotDate: 1 })
      .limit(2500)
      .select('snapshotDate container shippingLine warehouse modelPredictedTotalDays actualTotalTransitDays etaErrorDays modelConfidence mlCorrectionApplied isDelivered')
      .lean(),
    Container.find({ isDelivered: true })
      .sort({ loadingDate: -1 })
      .limit(40)
      .select('container shippingLine warehouse loadingDate startDate deliveryDate eta daysToDeliver')
      .lean(),
    computeHistoricalParamBenchmarks(modelState),
  ]);

  // 1. Warehouse Stock Aggregation with full raw buckets for client-side dynamic multi-warehouse filtering
  const perWarehouseMap: Record<
    string,
    {
      warehouse: string;
      warehouseGroup: string;
      tierBucket: TierBucket;
      fifoAging: Record<string, { entries: number; cbm: number; weightKg: number; cartons: number }>;
      stackingZones: Record<string, { entries: number; cbm: number; weightKg: number; cartons: number }>;
      densityMix: Record<string, { entries: number; cbm: number; weightKg: number; cartons: number }>;
      categories: Record<string, { entries: number; cbm: number; weightKg: number; cartons: number; riskSum: number }>;
      waitingAges: number[];
      candidates: typeof candidates;
    }
  > = {};

  const ensureWh = (whName: string, groupKey: string) => {
    if (!perWarehouseMap[whName]) {
      const aging: Record<string, { entries: number; cbm: number; weightKg: number; cartons: number }> = {};
      for (const b of FIFO_AGING_BANDS) aging[b.label] = { entries: 0, cbm: 0, weightKg: 0, cartons: 0 };
      const dens: Record<string, { entries: number; cbm: number; weightKg: number; cartons: number }> = {
        'Light (<250 kg/m³)': { entries: 0, cbm: 0, weightKg: 0, cartons: 0 },
        'Balanced (250-450 kg/m³)': { entries: 0, cbm: 0, weightKg: 0, cartons: 0 },
        'Dense (450-700 kg/m³)': { entries: 0, cbm: 0, weightKg: 0, cartons: 0 },
        'Heavy (>700 kg/m³)': { entries: 0, cbm: 0, weightKg: 0, cartons: 0 },
      };
      perWarehouseMap[whName] = {
        warehouse: whName,
        warehouseGroup: groupKey,
        tierBucket: makeTierBucket(),
        fifoAging: aging,
        stackingZones: {},
        densityMix: dens,
        categories: {},
        waitingAges: [],
        candidates: [],
      };
    }
    return perWarehouseMap[whName];
  };

  for (const c of candidates) {
    const whName = canonicalizeMlWarehouseName(c.warehouse || 'UNKNOWN') || 'UNKNOWN';
    if (whName === 'UNKNOWN') continue;
    const wObj = ensureWh(whName, c.warehouseGroup);
    const tier = classifyFourRiskTier(c.riskScore, c.cargoType, c.riskLevel);
    addTierMetrics(wObj.tierBucket, tier, c.availableCbm, c.availableQty, c.availableWeightKg);
    wObj.candidates.push(c);

    if (!c.dateAnomaly && c.fifoAgeDays >= 0) {
      wObj.waitingAges.push(c.fifoAgeDays);
      for (const b of FIFO_AGING_BANDS) {
        if (c.fifoAgeDays >= b.min && c.fifoAgeDays <= b.max) {
          wObj.fifoAging[b.label].entries += 1;
          wObj.fifoAging[b.label].cbm += c.availableCbm;
          wObj.fifoAging[b.label].weightKg += c.availableWeightKg;
          wObj.fifoAging[b.label].cartons += c.availableQty;
          break;
        }
      }
    }

    const sz = c.stackingZone || 'MID_STANDARD';
    if (!wObj.stackingZones[sz]) wObj.stackingZones[sz] = { entries: 0, cbm: 0, weightKg: 0, cartons: 0 };
    wObj.stackingZones[sz].entries += 1;
    wObj.stackingZones[sz].cbm += c.availableCbm;
    wObj.stackingZones[sz].weightKg += c.availableWeightKg;
    wObj.stackingZones[sz].cartons += c.availableQty;

    const densKey =
      c.densityKgPerCbm < 250
        ? 'Light (<250 kg/m³)'
        : c.densityKgPerCbm <= 450
        ? 'Balanced (250-450 kg/m³)'
        : c.densityKgPerCbm <= 700
        ? 'Dense (450-700 kg/m³)'
        : 'Heavy (>700 kg/m³)';
    wObj.densityMix[densKey].entries += 1;
    wObj.densityMix[densKey].cbm += c.availableCbm;
    wObj.densityMix[densKey].weightKg += c.availableWeightKg;
    wObj.densityMix[densKey].cartons += c.availableQty;

    const cat = c.itemCategory || 'GENERAL';
    if (!wObj.categories[cat]) wObj.categories[cat] = { entries: 0, cbm: 0, weightKg: 0, cartons: 0, riskSum: 0 };
    wObj.categories[cat].entries += 1;
    wObj.categories[cat].cbm += c.availableCbm;
    wObj.categories[cat].weightKg += c.availableWeightKg;
    wObj.categories[cat].cartons += c.availableQty;
    wObj.categories[cat].riskSum += c.riskScore;
  }

  // Greedy FIFO 40ft simulation ("If Load CBM vs Weight per Warehouse Container")
  const simulateIfLoadedPerWarehouse = (cands: typeof candidates) => {
    const sorted = [...cands].sort((a, b) => a.effectiveSortDateMs - b.effectiveSortDateMs);
    const simulatedContainers: Array<{
      containerIdx: number;
      cbm: number;
      weightKg: number;
      cartons: number;
      entries: number;
      spaceUtilPct: number;
      weightUtilPct: number;
    }> = [];

    let cur = { cbm: 0, weightKg: 0, cartons: 0, entries: 0 };
    for (const item of sorted) {
      if (item.availableCbm <= 0 && item.availableWeightKg <= 0) continue;
      if (cur.entries > 0 && (cur.cbm + item.availableCbm > 68.5 || cur.weightKg + item.availableWeightKg > 28500)) {
        simulatedContainers.push({
          containerIdx: simulatedContainers.length + 1,
          cbm: Math.round(cur.cbm * 100) / 100,
          weightKg: Math.round(cur.weightKg),
          cartons: cur.cartons,
          entries: cur.entries,
          spaceUtilPct: Math.round((cur.cbm / 68.0) * 1000) / 10,
          weightUtilPct: Math.round((cur.weightKg / 28000) * 1000) / 10,
        });
        cur = { cbm: 0, weightKg: 0, cartons: 0, entries: 0 };
      }
      cur.cbm += Math.min(68.0, item.availableCbm);
      cur.weightKg += Math.min(28000, item.availableWeightKg);
      cur.cartons += item.availableQty;
      cur.entries += 1;
    }
    if (cur.entries > 0) {
      simulatedContainers.push({
        containerIdx: simulatedContainers.length + 1,
        cbm: Math.round(cur.cbm * 100) / 100,
        weightKg: Math.round(cur.weightKg),
        cartons: cur.cartons,
        entries: cur.entries,
        spaceUtilPct: Math.round((cur.cbm / 68.0) * 1000) / 10,
        weightUtilPct: Math.round((cur.weightKg / 28000) * 1000) / 10,
      });
    }

    const fullOnes = simulatedContainers.length > 1 ? simulatedContainers.slice(0, -1) : simulatedContainers;
    const avgCbm = fullOnes.length ? fullOnes.reduce((s, c) => s + c.cbm, 0) / fullOnes.length : 0;
    const avgWt = fullOnes.length ? fullOnes.reduce((s, c) => s + c.weightKg, 0) / fullOnes.length : 0;
    const avgCtn = fullOnes.length ? fullOnes.reduce((s, c) => s + c.cartons, 0) / fullOnes.length : 0;
    const spacePct = Math.round((avgCbm / 68.0) * 1000) / 10;
    const wtPct = Math.round((avgWt / 28000) * 1000) / 10;

    return {
      projectedContainersCount: simulatedContainers.length,
      avgContainerCbm: Math.round(avgCbm * 100) / 100,
      avgContainerWeightKg: Math.round(avgWt),
      avgContainerCartons: Math.round(avgCtn),
      spaceUtilPct: spacePct,
      weightUtilPct: wtPct,
      limitingFactor:
        Math.abs(spacePct - wtPct) <= 10
          ? 'BALANCED'
          : spacePct > wtPct
          ? 'SPACE (68 CBM first)'
          : 'WEIGHT (28 Ton first)',
      first3Containers: simulatedContainers.slice(0, 3),
    };
  };

  const warehouseInventory = Object.values(perWarehouseMap)
    .map((w) => {
      const fmt = formatTierPercentages(w.tierBucket);
      const waitingStats = calcSummaryStats(w.waitingAges, 1);
      return {
        warehouse: w.warehouse,
        warehouseGroup: w.warehouseGroup,
        entryCount: w.tierBucket.totalEntries,
        totalCbm: fmt.totalCbm,
        totalCartons: fmt.totalCartons,
        totalWeightKg: fmt.totalWeightKg,
        containersNeededBy68Cbm: Math.round((fmt.totalCbm / 68.0) * 10) / 10,
        containersNeededBy28Ton: Math.round((fmt.totalWeightKg / 28000) * 10) / 10,
        avgDensityKgPerCbm: fmt.totalCbm > 0 ? Math.round(fmt.totalWeightKg / fmt.totalCbm) : 0,
        rawBuckets: w.tierBucket,
        riskAnalysis: fmt,
        waitingStats,
        fifoAging: w.fifoAging,
        stackingZones: w.stackingZones,
        densityMix: w.densityMix,
        categories: w.categories,
        ifLoadedProjection: simulateIfLoadedPerWarehouse(w.candidates),
      };
    })
    .sort((a, b) => b.totalCbm - a.totalCbm);

  // 2. Container-wise Raw & Time-to-Load Data across ALL Statuses (Loading, In Transit, Delivered, Predicted)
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

  const containerRecords: any[] = [];

  for (const c of containersList as any[]) {
    const cAlias = String(c.container || '').trim().toUpperCase();
    const cShips = shipsByCont.get(cAlias) || [];
    const bucket = makeTierBucket();
    let riskScoreSum = 0;
    let riskScoreCnt = 0;

    const ldStr = String(c.loadingDate || c.startDate || '').slice(0, 10);
    const ldMs = /^\d{4}-\d{2}-\d{2}$/.test(ldStr) ? new Date(ldStr + 'T00:00:00Z').getTime() : NaN;

    const durationBuckets: Record<string, { entries: number; cbm: number; weightKg: number; cartons: number }> = {};
    for (const b of DURATION_BANDS) durationBuckets[b.label] = { entries: 0, cbm: 0, weightKg: 0, cartons: 0 };

    const timedEntries: Array<{ days: number; receipt: string; cbm: number; wt: number; ctn: number }> = [];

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
          timedEntries.push({
            days: diffDays,
            receipt: String(s.receipt || ''),
            cbm: v,
            wt: w,
            ctn: q,
          });
          for (const b of DURATION_BANDS) {
            if (diffDays >= b.min && diffDays <= b.max) {
              durationBuckets[b.label].entries += 1;
              durationBuckets[b.label].cbm += v;
              durationBuckets[b.label].weightKg += w;
              durationBuckets[b.label].cartons += q;
              break;
            }
          }
        }
      }
    }

    const totCbm = Math.round((bucket.totalCbm || parseMetricNumber(c.totalVolume)) * 100) / 100;
    const totWt = Math.round(bucket.totalWeightKg || parseMetricNumber(c.totalWeight));
    const totCtn = bucket.totalCartons || Number(c.totalQuantity || 0);
    const liveStatusRes = computeContainerStatus(c);
    const liveStatus = liveStatusRes?.status || '';
    let statusBucket: 'Loading' | 'In Transit' | 'Delivered' = 'In Transit';
    const hasActualCntr = Boolean(String(c.containerNumber || '').trim());
    if (c.isDelivered || /delivered/i.test(String(liveStatus || c.planStatus || c.status || ''))) {
      statusBucket = 'Delivered';
    } else if ((!c.isFinalized && !hasActualCntr) || /planning|draft|loading/i.test(String(c.planStatus || ''))) {
      statusBucket = 'Loading';
    }

    const dayArr = timedEntries.map((t) => t.days);
    const dayStats = calcSummaryStats(dayArr, 1);
    let minItem = timedEntries[0] || null;
    let maxItem = timedEntries[0] || null;
    let sumCbmDays = 0;
    let sumWtDays = 0;
    let sumCtnDays = 0;
    let timedCbm = 0;
    let timedWtKg = 0;
    let timedCartons = 0;
    for (const te of timedEntries) {
      if (!minItem || te.days < minItem.days) minItem = te;
      if (!maxItem || te.days > maxItem.days) maxItem = te;
      sumCbmDays += te.days * te.cbm;
      sumWtDays += te.days * te.wt;
      sumCtnDays += te.days * te.ctn;
      timedCbm += te.cbm;
      timedWtKg += te.wt;
      timedCartons += te.ctn;
    }

    containerRecords.push({
      id: `DB:${c.container}`,
      container: c.container,
      containerNumber: c.containerNumber || '',
      warehouse: canonicalizeMlWarehouseName(c.warehouse || '') || 'UNKNOWN',
      warehouseGroup: resolveWarehouseGroup(c.warehouse || '').groupKey,
      statusBucket,
      rawStatus: liveStatus || c.planStatus || c.status || statusBucket,
      loadingDate: ldStr,
      entryCount: cShips.length,
      totalCbm: totCbm,
      totalWeightKg: totWt,
      totalCartons: totCtn,
      spaceUtilPct: Math.round((totCbm / 68.0) * 1000) / 10,
      weightUtilPct: Math.round((totWt / 28000) * 1000) / 10,
      avgRiskScore: riskScoreCnt > 0 ? Math.round(riskScoreSum / riskScoreCnt) : 0,
      avgDaysToLoad: dayStats.avg,
      minDaysToLoad: dayStats.min,
      minReceipt: minItem?.receipt || '',
      minReceiptCount: dayStats.minCount,
      maxDaysToLoad: dayStats.max,
      maxReceipt: maxItem?.receipt || '',
      maxReceiptCount: dayStats.maxCount,
      stdDevDays: dayStats.stdDev,
      rawBuckets: bucket,
      timeRaw: {
        entryCount: timedEntries.length,
        sumDays: dayArr.reduce((a, b) => a + b, 0),
        minDays: dayStats.min,
        minCount: dayStats.minCount,
        maxDays: dayStats.max,
        maxCount: dayStats.maxCount,
        sumCbmDays,
        sumWtDays,
        sumCtnDays,
        timedCbm: Math.round(timedCbm * 100) / 100,
        timedWtKg: Math.round(timedWtKg),
        timedCartons,
        minLotCbm: timedEntries.length ? Math.round(Math.min(...timedEntries.map((t) => t.cbm)) * 100) / 100 : 0,
        maxLotCbm: timedEntries.length ? Math.round(Math.max(...timedEntries.map((t) => t.cbm)) * 100) / 100 : 0,
        minLotWtKg: timedEntries.length ? Math.round(Math.min(...timedEntries.map((t) => t.wt))) : 0,
        maxLotWtKg: timedEntries.length ? Math.round(Math.max(...timedEntries.map((t) => t.wt))) : 0,
        minLotCtn: timedEntries.length ? Math.min(...timedEntries.map((t) => t.ctn)) : 0,
        maxLotCtn: timedEntries.length ? Math.max(...timedEntries.map((t) => t.ctn)) : 0,
        durationBuckets,
      },
      riskAnalysis: formatTierPercentages({
        ...bucket,
        totalCbm: totCbm || bucket.totalCbm,
        totalWeightKg: totWt || bucket.totalWeightKg,
      }),
    });
  }

  // Include active Predicted plans alongside DB containers
  (predictedPlansList as any[]).forEach((p, idx) => {
    const items = Array.isArray(p.items) ? p.items : [];
    const bucket = makeTierBucket();
    const durationBuckets: Record<string, { entries: number; cbm: number; weightKg: number; cartons: number }> = {};
    for (const b of DURATION_BANDS) durationBuckets[b.label] = { entries: 0, cbm: 0, weightKg: 0, cartons: 0 };

    let riskScoreSum = 0;
    const timedEntries: Array<{ days: number; receipt: string; cbm: number; wt: number; ctn: number }> = [];
    for (const it of items) {
      const tier = classifyFourRiskTier(Number(it.riskScore || 15), String(it.cargoType || 'normal'), String(it.riskLevel || 'LOW'));
      const cbm = Number(it.plannedCbm || 0);
      const q = Number(it.plannedQty || 0);
      const w = Number(it.plannedWeightKg || 0);
      addTierMetrics(bucket, tier, cbm, q, w);
      riskScoreSum += Number(it.riskScore || 15);
      if (it.fifoAgeDays !== undefined) {
        const d = Math.max(0, Number(it.fifoAgeDays || 0));
        timedEntries.push({ days: d, receipt: String(it.receipt || ''), cbm, wt: w, ctn: q });
        for (const b of DURATION_BANDS) {
          if (d >= b.min && d <= b.max) {
            durationBuckets[b.label].entries += 1;
            durationBuckets[b.label].cbm += cbm;
            durationBuckets[b.label].weightKg += w;
            durationBuckets[b.label].cartons += q;
            break;
          }
        }
      }
    }
    const dayStats = calcSummaryStats(timedEntries.map((t) => t.days), 1);
    let sumCbmDays = 0;
    let sumWtDays = 0;
    let sumCtnDays = 0;
    for (const te of timedEntries) {
      sumCbmDays += te.days * te.cbm;
      sumWtDays += te.days * te.wt;
      sumCtnDays += te.days * te.ctn;
    }

    containerRecords.unshift({
      id: `PRED:${p._id}`,
      container: `${p.suggestedPlanAlias} (P${idx + 1})`,
      containerNumber: '',
      warehouse:
        Array.isArray(p.warehouses) && p.warehouses.length > 0
          ? Array.from(new Set(p.warehouses.map((w: string) => canonicalizeMlWarehouseName(w)).filter(Boolean))).join(', ')
          : p.warehouseGroup === 'GUANGZHOU_GROUP'
          ? 'RS-21'
          : 'AS-14, YW-55',
      warehouseGroup: p.warehouseGroup,
      statusBucket: 'Predicted',
      rawStatus: 'Predicted Plan',
      loadingDate: p.createdAt ? new Date(p.createdAt).toISOString().slice(0, 10) : '',
      entryCount: items.length,
      totalCbm: Math.round(bucket.totalCbm * 100) / 100,
      totalWeightKg: Math.round(bucket.totalWeightKg),
      totalCartons: Math.round(bucket.totalCartons),
      spaceUtilPct: Math.round((bucket.totalCbm / 68.0) * 1000) / 10,
      weightUtilPct: Math.round((bucket.totalWeightKg / 28000) * 1000) / 10,
      avgRiskScore: items.length > 0 ? Math.round(riskScoreSum / items.length) : 0,
      avgDaysToLoad: dayStats.avg,
      minDaysToLoad: dayStats.min,
      minReceipt: timedEntries[0]?.receipt || '',
      minReceiptCount: dayStats.minCount,
      maxDaysToLoad: dayStats.max,
      maxReceipt: timedEntries[timedEntries.length - 1]?.receipt || '',
      maxReceiptCount: dayStats.maxCount,
      stdDevDays: dayStats.stdDev,
      rawBuckets: bucket,
      timeRaw: {
        entryCount: timedEntries.length,
        sumDays: timedEntries.reduce((a, b) => a + b.days, 0),
        minDays: dayStats.min,
        minCount: dayStats.minCount,
        maxDays: dayStats.max,
        maxCount: dayStats.maxCount,
        sumCbmDays,
        sumWtDays,
        sumCtnDays,
        timedCbm: Math.round(bucket.totalCbm * 100) / 100,
        timedWtKg: Math.round(bucket.totalWeightKg),
        timedCartons: Math.round(bucket.totalCartons),
        minLotCbm: timedEntries.length ? Math.round(Math.min(...timedEntries.map((t) => t.cbm)) * 100) / 100 : 0,
        maxLotCbm: timedEntries.length ? Math.round(Math.max(...timedEntries.map((t) => t.cbm)) * 100) / 100 : 0,
        minLotWtKg: timedEntries.length ? Math.round(Math.min(...timedEntries.map((t) => t.wt))) : 0,
        maxLotWtKg: timedEntries.length ? Math.round(Math.max(...timedEntries.map((t) => t.wt))) : 0,
        minLotCtn: timedEntries.length ? Math.min(...timedEntries.map((t) => t.ctn)) : 0,
        maxLotCtn: timedEntries.length ? Math.max(...timedEntries.map((t) => t.ctn)) : 0,
        durationBuckets,
      },
      riskAnalysis: formatTierPercentages(bucket),
    });
  });

  // 3. ETA Model Learning Curve & Success Rate (Actual vs Predicted)
  const snapsByDate: Record<
    string,
    {
      date: string;
      total: number;
      delivered: number;
      absErrors: number[];
      confSum: number;
      correctedCount: number;
    }
  > = {};

  for (const s of etaSnapshots as any[]) {
    const dt = String(s.snapshotDate || '').slice(0, 10);
    if (!dt) continue;
    if (!snapsByDate[dt]) {
      snapsByDate[dt] = { date: dt, total: 0, delivered: 0, absErrors: [], confSum: 0, correctedCount: 0 };
    }
    const g = snapsByDate[dt];
    g.total++;
    g.confSum += Number(s.modelConfidence || 0.7);
    if (s.mlCorrectionApplied) g.correctedCount++;
    if (s.isDelivered && typeof s.etaErrorDays === 'number') {
      g.delivered++;
      g.absErrors.push(Math.abs(s.etaErrorDays));
    }
  }

  // Group Latest Delivered Snapshot / Delivered Containers for Actual vs Predicted Transit Comparison
  const deliveredSnapLatestByCont = new Map<string, any>();
  for (const s of etaSnapshots as any[]) {
    if (s.isDelivered && typeof s.actualTotalTransitDays === 'number' && typeof s.modelPredictedTotalDays === 'number') {
      deliveredSnapLatestByCont.set(s.container, s);
    }
  }

  // Supplement from Container docs if snapshots are sparse on delivered labels
  const deliveredContainerRows: Array<{
    container: string;
    shippingLine: string;
    warehouse: string;
    predictedDays: number;
    actualDays: number;
    errorDays: number;
    absErrorDays: number;
    within3Days: boolean;
  }> = [];

  for (const [, s] of deliveredSnapLatestByCont.entries()) {
    const err = Number(s.etaErrorDays ?? s.actualTotalTransitDays - s.modelPredictedTotalDays);
    deliveredContainerRows.push({
      container: s.container,
      shippingLine: s.shippingLine || '',
      warehouse: s.warehouse || '',
      predictedDays: Math.round(s.modelPredictedTotalDays * 10) / 10,
      actualDays: Math.round(s.actualTotalTransitDays * 10) / 10,
      errorDays: Math.round(err * 10) / 10,
      absErrorDays: Math.round(Math.abs(err) * 10) / 10,
      within3Days: Math.abs(err) <= 3,
    });
  }

  if (deliveredContainerRows.length === 0) {
    for (const c of deliveredContainers as any[]) {
      const ldStr = String(c.loadingDate || c.startDate || '').slice(0, 10);
      const delStr = String(c.deliveryDate || '').slice(0, 10);
      const etaStr = String(c.eta || '').slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(ldStr) && /^\d{4}-\d{2}-\d{2}$/.test(delStr) && /^\d{4}-\d{2}-\d{2}$/.test(etaStr)) {
        const ldMs = new Date(ldStr + 'T00:00:00Z').getTime();
        const delMs = new Date(delStr + 'T00:00:00Z').getTime();
        const etaMs = new Date(etaStr + 'T00:00:00Z').getTime();
        const actualDays = Math.round((delMs - ldMs) / 86400000);
        const predictedDays = Math.round((etaMs - ldMs) / 86400000);
        if (actualDays > 5 && actualDays < 150 && predictedDays > 5 && predictedDays < 150) {
          const err = actualDays - predictedDays;
          deliveredContainerRows.push({
            container: c.container,
            shippingLine: c.shippingLine || '',
            warehouse: c.warehouse || '',
            predictedDays,
            actualDays,
            errorDays: err,
            absErrorDays: Math.abs(err),
            within3Days: Math.abs(err) <= 3,
          });
        }
      }
    }
  }

  const etaLearningCurve = Object.values(snapsByDate)
    .sort((a, b) => a.date.localeCompare(b.date))
    .slice(-30)
    .map((g) => {
      const mae = g.absErrors.length ? g.absErrors.reduce((x, y) => x + y, 0) / g.absErrors.length : 0;
      const w3 = g.absErrors.length ? (g.absErrors.filter((e) => e <= 3).length / g.absErrors.length) * 100 : 0;
      const w5 = g.absErrors.length ? (g.absErrors.filter((e) => e <= 5).length / g.absErrors.length) * 100 : 0;
      return {
        snapshotDate: g.date,
        totalContainersTracked: g.total,
        deliveredSamples: g.delivered,
        maeDays: Math.round(mae * 10) / 10,
        within3DaysPct: Math.round(w3 * 10) / 10,
        within5DaysPct: Math.round(w5 * 10) / 10,
        avgConfidencePct: g.total > 0 ? Math.round((g.confSum / g.total) * 1000) / 10 : 0,
        correctionRatePct: g.total > 0 ? Math.round((g.correctedCount / g.total) * 1000) / 10 : 0,
      };
    });

  const allEtaAbsErrs = deliveredContainerRows.map((d) => d.absErrorDays);
  const etaSummary = {
    totalSnapshots: (etaSnapshots as any[]).length,
    distinctDays: Object.keys(snapsByDate).length,
    evaluatedDeliveredCount: deliveredContainerRows.length,
    overallMaeDays: allEtaAbsErrs.length
      ? Math.round((allEtaAbsErrs.reduce((a, b) => a + b, 0) / allEtaAbsErrs.length) * 10) / 10
      : 0,
    within3DaysSuccessPct: allEtaAbsErrs.length
      ? Math.round((allEtaAbsErrs.filter((e) => e <= 3).length / allEtaAbsErrs.length) * 1000) / 10
      : 0,
    within5DaysSuccessPct: allEtaAbsErrs.length
      ? Math.round((allEtaAbsErrs.filter((e) => e <= 5).length / allEtaAbsErrs.length) * 1000) / 10
      : 0,
    within7DaysSuccessPct: allEtaAbsErrs.length
      ? Math.round((allEtaAbsErrs.filter((e) => e <= 7).length / allEtaAbsErrs.length) * 1000) / 10
      : 0,
    avgConfidencePct:
      (etaSnapshots as any[]).length > 0
        ? Math.round(
            ((etaSnapshots as any[]).reduce((s, x) => s + Number(x.modelConfidence || 0.7), 0) /
              (etaSnapshots as any[]).length) *
              1000
          ) / 10
        : 0,
  };

  // 4. New Load Plan Model Learning Curve & Success Rate (Actual vs Predicted)
  const actualContMap = new Map<string, any>();
  for (const c of containersList as any[]) {
    actualContMap.set(String(c.container || '').trim().toUpperCase(), c);
  }

  const lpMatchHistory: any[] = [];
  for (const p of allMatchedPredictions as any[]) {
    const fm = p.feedbackMatch;
    const actualContKey = String(fm?.matchedContainer || p.appliedContainer || '').trim().toUpperCase();
    const dbCont = actualContKey ? actualContMap.get(actualContKey) : null;
    const predCbm = Number(p.predictedTotals?.totalCbm || 0);
    const predWt = Number(p.predictedTotals?.totalPayloadKg || 0);
    const actCbm = Number(fm?.actualTotals?.totalCbm ?? parseMetricNumber(dbCont?.totalVolume) ?? 0);
    const actWt = Number(fm?.actualTotals?.totalPayloadKg ?? parseMetricNumber(dbCont?.totalWeight) ?? 0);

    const cbmAccuracyPct =
      predCbm > 0 && actCbm > 0 ? Math.max(0, Math.round((1 - Math.abs(predCbm - actCbm) / Math.max(predCbm, actCbm)) * 1000) / 10) : 0;
    const weightAccuracyPct =
      predWt > 0 && actWt > 0 ? Math.max(0, Math.round((1 - Math.abs(predWt - actWt) / Math.max(predWt, actWt)) * 1000) / 10) : 0;

    const failureRatePct = Math.round(Math.max(0, 100 - Number(fm?.overallAccuracyPct ?? cbmAccuracyPct ?? 0)) * 10) / 10;

    lpMatchHistory.push({
      date: (fm?.matchedAt ? new Date(fm.matchedAt) : new Date(p.createdAt || Date.now())).toISOString().slice(0, 10),
      label: `${p.containerSlotLabel ? `${p.containerSlotLabel}-` : ''}${p.optionKey || p.suggestedPlanAlias} → ${actualContKey || 'Applied'}`,
      predictedAlias: p.suggestedPlanAlias,
      actualContainer: actualContKey || 'Applied',
      containerSlotLabel: p.containerSlotLabel || 'C1',
      winningOption: p.optionKey || 'P1',
      warehouseGroup: p.warehouseGroup,
      overallAccuracyPct: Number(fm?.overallAccuracyPct ?? cbmAccuracyPct ?? 0),
      failureRatePct,
      f1Pct: Number(fm?.receiptF1 ?? 0),
      quantityMatchPct: Number(fm?.quantityMatchPct ?? 0),
      predictedCbm: Math.round(predCbm * 100) / 100,
      actualCbm: Math.round(actCbm * 100) / 100,
      predictedWeightKg: Math.round(predWt),
      actualWeightKg: Math.round(actWt),
      cbmAccuracyPct,
      weightAccuracyPct,
    });
  }

  // Fallback / supplement from feedbackCalibration.recentMatchLogs if match docs aren't duplicated
  const recentLogs: any[] = modelState?.feedbackCalibration?.recentMatchLogs || [];
  if (lpMatchHistory.length === 0 && recentLogs.length > 0) {
    for (const lg of recentLogs) {
      lpMatchHistory.push({
        date: lg.matchedAt ? new Date(lg.matchedAt).toISOString().slice(0, 10) : '',
        label: `${lg.predictedAlias} → ${lg.actualContainer}`,
        predictedAlias: lg.predictedAlias,
        actualContainer: lg.actualContainer,
        warehouseGroup: lg.warehouseGroup,
        overallAccuracyPct: Number(lg.overallAccuracyPct || 0),
        f1Pct: Number(lg.f1Pct || 0),
        quantityMatchPct: 0,
        predictedCbm: 0,
        actualCbm: 0,
        predictedWeightKg: 0,
        actualWeightKg: 0,
        cbmAccuracyPct: Number(lg.overallAccuracyPct || 0),
        weightAccuracyPct: Number(lg.overallAccuracyPct || 0),
      });
    }
  }

  // 4b. Dedicated Live Prediction vs Actual Loading Sheet Success Rate Graph starting Dec 2, 2026
  const TRACKING_START_DATE = '2026-12-02';
  const startCutoffMs = new Date(`${TRACKING_START_DATE}T00:00:00.000Z`).getTime();
  const dec2Events: Array<{
    date: string;
    label: string;
    predictedAlias: string;
    actualContainer: string;
    warehouseGroup: string;
    overallAccuracyPct: number;
    f1Pct: number;
    quantityMatchPct: number;
    cbmAccuracyPct: number;
    weightAccuracyPct: number;
    predictedCbm: number;
    actualCbm: number;
  }> = [];

  for (const row of lpMatchHistory) {
    const dtStr = String(row.date || '').slice(0, 10);
    if (dtStr && dtStr >= TRACKING_START_DATE) {
      dec2Events.push(row);
    }
  }

  const allPredsDec2 = [
    ...((predictedPlansList as any[]) || []),
    ...((allMatchedPredictions as any[]) || []),
  ].filter((p: any) => {
    const ms = p?.createdAt ? new Date(p.createdAt).getTime() : 0;
    return ms >= startCutoffMs;
  });
  const uniqueDec2PredIds = new Set(allPredsDec2.map((p: any) => String(p._id)));
  const predCountByDate = new Map<string, number>();
  const seenPredForDay = new Set<string>();
  for (const p of allPredsDec2) {
    const pid = String(p._id);
    if (seenPredForDay.has(pid)) continue;
    seenPredForDay.add(pid);
    const dStr = new Date(p.createdAt).toISOString().slice(0, 10);
    if (dStr >= TRACKING_START_DATE) {
      predCountByDate.set(dStr, (predCountByDate.get(dStr) || 0) + 1);
    }
  }

  const todayIsoDate = new Date().toISOString().slice(0, 10);
  const allDatesSet = new Set<string>([TRACKING_START_DATE]);
  if (todayIsoDate >= TRACKING_START_DATE) allDatesSet.add(todayIsoDate);
  for (const k of predCountByDate.keys()) allDatesSet.add(k);
  for (const ev of dec2Events) if (ev.date) allDatesSet.add(ev.date);

  const dec2DailySeries = Array.from(allDatesSet)
    .sort((a, b) => a.localeCompare(b))
    .map((dateStr) => {
      const dayMatches = dec2Events.filter((e) => e.date === dateStr);
      const avgSuccess = dayMatches.length
        ? Math.round((dayMatches.reduce((s, e) => s + Number(e.overallAccuracyPct || 0), 0) / dayMatches.length) * 10) / 10
        : null;
      const avgF1 = dayMatches.length
        ? Math.round((dayMatches.reduce((s, e) => s + Number(e.f1Pct || 0), 0) / dayMatches.length) * 10) / 10
        : null;
      const avgCbm = dayMatches.length
        ? Math.round((dayMatches.reduce((s, e) => s + Number(e.cbmAccuracyPct || 0), 0) / dayMatches.length) * 10) / 10
        : null;
      const avgQty = dayMatches.length
        ? Math.round((dayMatches.reduce((s, e) => s + Number(e.quantityMatchPct || 0), 0) / dayMatches.length) * 10) / 10
        : null;
      return {
        date: dateStr,
        predictedCount: predCountByDate.get(dateStr) || 0,
        matchedCount: dayMatches.length,
        avgSuccessRatePct: avgSuccess,
        avgFailureRatePct: avgSuccess !== null ? Math.round((100 - avgSuccess) * 10) / 10 : null,
        avgF1Pct: avgF1,
        avgCbmAccuracyPct: avgCbm,
        avgQtyMatchPct: avgQty,
      };
    });

  const dec2AvgSuccess = dec2Events.length
    ? Math.round((dec2Events.reduce((s, e) => s + Number(e.overallAccuracyPct || 0), 0) / dec2Events.length) * 10) / 10
    : 0;
  const frozenPendingCount = ((predictedPlansList as any[]) || []).filter((p) => p.status === 'Frozen').length;
  const dec2SuccessTracking = {
    startDate: TRACKING_START_DATE,
    predictedCount: uniqueDec2PredIds.size,
    frozenPendingCount,
    matchedCount: dec2Events.length,
    avgSuccessRatePct: dec2AvgSuccess,
    avgFailureRatePct: dec2Events.length ? Math.round((100 - dec2AvgSuccess) * 10) / 10 : 0,
    avgF1Pct: dec2Events.length
      ? Math.round((dec2Events.reduce((s, e) => s + Number(e.f1Pct || 0), 0) / dec2Events.length) * 10) / 10
      : 0,
    avgCbmAccuracyPct: dec2Events.length
      ? Math.round((dec2Events.reduce((s, e) => s + Number(e.cbmAccuracyPct || 0), 0) / dec2Events.length) * 10) / 10
      : 0,
    dailySeries: dec2DailySeries,
    matchedEvents: dec2Events,
  };

  let etaOptunaSummary: any = null;
  try {
    const etaJsonPath = path.join(process.cwd(), 'ml', 'trained_model_summary.json');
    if (fs.existsSync(etaJsonPath)) {
      const parsedEta = JSON.parse(fs.readFileSync(etaJsonPath, 'utf8'));
      const sm = parsedEta?.stageModels || {};
      etaOptunaSummary = {
        algorithm: parsedEta?.primaryAlgorithm || '',
        optunaTrialsPerStage: parsedEta?.optunaTrialsPerStage || 50,
        loadToDelivCvMaeDays: sm?.load_to_deliv?.ensembleCvMaeDays ?? null,
        loadToDelivWithin3dPct: sm?.load_to_deliv?.oofWithin3DaysPct ?? null,
        portToDelivCvMaeDays: sm?.port_to_deliv?.ensembleCvMaeDays ?? null,
        portToDelivWithin3dPct: sm?.port_to_deliv?.oofWithin3DaysPct ?? null,
        portToDelivWithin5dPct: sm?.port_to_deliv?.oofWithin5DaysPct ?? null,
        dryClearanceCvMaeDays: sm?.dry_clearance_buffer?.ensembleCvMaeDays ?? null,
        dryClearanceWithin3dPct: sm?.dry_clearance_buffer?.oofWithin3DaysPct ?? null,
        seaClearanceCvMaeDays: sm?.sea_clearance_buffer?.ensembleCvMaeDays ?? null,
        loadToDelivTrace: sm?.load_to_deliv?.optuna50LoopTrace || [],
        portToDelivTrace: sm?.port_to_deliv?.optuna50LoopTrace || [],
      };
    }
  } catch {
    // non-fatal if summary JSON absent
  }

  const m = modelState?.metrics || {};
  const pairedCbmRows = lpMatchHistory.filter((x) => x.predictedCbm > 0 && x.actualCbm > 0);
  const loadPlanLearningAnalytics = {
    summary: {
      historicalContainersAnalyzed: Number(modelState?.historicalContainersAnalyzed || 0),
      historicalShipmentsAnalyzed: Number(modelState?.historicalShipmentsAnalyzed || 0),
      historicalReceiptsAnalyzed: Number(modelState?.historicalReceiptsAnalyzed || 0),
      confirmedFeedbackCount: Number(modelState?.confirmedFeedbackCount || lpMatchHistory.length),
      selectionRocAucPct: Math.round(Number(m.selectionRocAuc || 0) * 1000) / 10,
      selectionAccuracyPct: Math.round(Number(m.selectionAccuracy || 0) * 1000) / 10,
      selectionF1Pct: Math.round(Number(m.selectionF1 || 0) * 1000) / 10,
      regularizationRegime: m.regularizationRegime || 'balanced',
      groupedCvRocAucPct: Math.round(Number(m.groupedCvRocAuc || m.selectionRocAuc || 0) * 1000) / 10,
      groupedCvAccuracyPct: Math.round(Number(m.groupedCvAccuracy || m.selectionAccuracy || 0) * 1000) / 10,
      groupedCvTrainRocAucPct: Math.round(Number(m.groupedCvTrainRocAuc || 0) * 1000) / 10,
      groupedCvOverfitGapPct: Math.round(Number(m.groupedCvOverfitGap || 0) * 1000) / 10,
      walkForwardQ4RocAucPct: Math.round(Number(m.walkForwardQ4RocAuc || 0) * 1000) / 10,
      walkForwardQ4AccuracyPct: Math.round(Number(m.walkForwardQ4Accuracy || 0) * 1000) / 10,
      overfitGapPct: Math.round(Number(m.overfitGap || 0) * 1000) / 10,
      cvLearningCurve: Array.isArray(m.cvLearningCurve) ? m.cvLearningCurve : [],
      walkForwardSegments: Array.isArray(m.walkForwardSegments) ? m.walkForwardSegments : [],
      splitRatioMaePct: Math.round(Number(m.splitRatioMae || 0) * 1000) / 10,
      nlpAccuracyPct: Math.round(Number(m.nlpAccuracy || 0) * 1000) / 10,
      clusteringSilhouettePct: Math.round(Number(m.clusteringSilhouette || 0) * 1000) / 10,
      clusteringAlgorithm: m.clusteringAlgorithm || 'DBSCAN+Core',
      rlAvgEpisodeReward: Math.round(Number(m.rlAvgEpisodeReward || 0) * 100) / 100,
      avgMatchedF1Pct: Number(m.avgMatchedF1Pct || 0),
      avgMatchedAccuracyPct: Number(m.avgMatchedAccuracyPct || 0),
      avgCbmAccuracyPct: pairedCbmRows.length
        ? Math.round((pairedCbmRows.reduce((s, r) => s + r.cbmAccuracyPct, 0) / pairedCbmRows.length) * 10) / 10
        : 0,
      avgWeightAccuracyPct: pairedCbmRows.length
        ? Math.round((pairedCbmRows.reduce((s, r) => s + r.weightAccuracyPct, 0) / pairedCbmRows.length) * 10) / 10
        : 0,
      learnedAvgCbm: Number(m.containerCbmAvg || 0),
      learnedAvgPayloadKg: Number(m.containerPayloadKgAvg || 0),
      optuna50LoopTrace: Array.isArray(m.optuna50LoopTrace) ? m.optuna50LoopTrace : [],
      liveRegulationSignals: modelState?.liveRegulationSignals || null,
    },
    learningCurve: lpMatchHistory,
    dec2SuccessTracking,
  };

  // ML 15-Minute Training, 12 AM Daily Remarks Routine & AI Agent Failure Telemetry
  const [recentTelemetryLogs, aiCachedCount, whTotalCnt, whAiDoneCnt, whManualCnt, shTotalCnt, shAiDoneCnt] = await Promise.all([
    ApiUsageLog.find({
      apiName: { $in: ['ml_cron_15m', 'cron_12am_routine', 'sales_remarks_sync', 'groq_ai', 'nvidia_nemotron', 'gemini_ai'] },
    })
      .sort({ createdAt: -1 })
      .limit(200)
      .lean()
      .catch(() => []),
    AiCommodityBisCache.countDocuments().catch(() => 0),
    WarehouseReceipt.countDocuments().catch(() => 0),
    WarehouseReceipt.countDocuments({ aiClearanceSummary: { $nin: ['', null] } }).catch(() => 0),
    WarehouseReceipt.countDocuments({ salesRemarksLockedBySalesHead: true }).catch(() => 0),
    Shipment.countDocuments().catch(() => 0),
    Shipment.countDocuments({ aiClearanceSummary: { $nin: ['', null] } }).catch(() => 0),
  ]);

  const logsArr = recentTelemetryLogs as any[];
  const runs15Min = logsArr
    .filter((l) => l.apiName === 'ml_cron_15m')
    .slice(0, 48)
    .reverse()
    .map((l) => ({
      timestamp: l.createdAt ? new Date(l.createdAt).toISOString() : '',
      label: l.createdAt ? new Date(l.createdAt).toISOString().slice(5, 16).replace('T', ' ') : '',
      action: l.action || 'ml_15m_drift_check',
      status: l.status === 'error' ? 'failed' : 'success',
      durationMs: Number(l.latencyMs || 0),
      accuracyPct: Number(l.metadata?.selectionAccuracyPct ?? (Number(m.selectionAccuracy || 0) * 100)) || 0,
      rocAucPct: Number(l.metadata?.selectionRocAucPct ?? (Number(m.selectionRocAuc || 0) * 100)) || 0,
      driftTriggered: Boolean(l.metadata?.autoRetrainTriggered),
      pythonTrained: Boolean(l.metadata?.pythonTrained),
      errorMessage: l.errorMessage || '',
      modelVersion: l.model || '',
    }));

  const routine12AmRuns = logsArr
    .filter((l) => l.apiName === 'cron_12am_routine' || l.apiName === 'sales_remarks_sync')
    .slice(0, 30)
    .map((l) => ({
      timestamp: l.createdAt ? new Date(l.createdAt).toISOString() : '',
      apiName: l.apiName,
      action: l.action || '',
      status: l.status === 'error' ? 'failed' : 'success',
      processedTotal: Number(l.itemCount || l.metadata?.warehouseProcessed || 0),
      updatedTotal: Number(l.metadata?.updatedTotal ?? ((l.metadata?.warehouseUpdated || 0) + (l.metadata?.shipmentUpdated || 0))),
      warehouseProcessed: Number(l.metadata?.warehouseProcessed || 0),
      warehouseUpdated: Number(l.metadata?.warehouseUpdated || 0),
      shipmentProcessed: Number(l.metadata?.shipmentProcessed || 0),
      shipmentUpdated: Number(l.metadata?.shipmentUpdated || 0),
      skippedAlreadyEvaluated: Number(l.metadata?.skippedAlreadyEvaluated || 0),
      pendingOrFailedCount: Number(l.metadata?.pendingOrFailedCount || 0),
      aiVerifiedNewCount: Number(l.metadata?.aiVerifiedNewCount || 0),
      durationMs: Number(l.latencyMs || 0),
      errorMessage: l.errorMessage || '',
    }));

  const aiLogs = logsArr.filter((l) => ['groq_ai', 'nvidia_nemotron', 'gemini_ai'].includes(String(l.apiName || '')));
  const aiProvMap = new Map<string, { key: string; apiName: string; model: string; total: number; success: number; error: number; totalLatencyMs: number }>();
  for (const l of aiLogs) {
    const k = `${l.apiName}::${l.model || l.endpoint || 'default'}`;
    if (!aiProvMap.has(k)) {
      aiProvMap.set(k, {
        key: k,
        apiName: String(l.apiName || ''),
        model: String(l.model || l.endpoint || 'default'),
        total: 0,
        success: 0,
        error: 0,
        totalLatencyMs: 0,
      });
    }
    const cur = aiProvMap.get(k)!;
    cur.total++;
    if (l.status === 'error') cur.error++;
    else cur.success++;
    cur.totalLatencyMs += Number(l.latencyMs || 0);
  }
  const aiProviderStats = Array.from(aiProvMap.values()).map((p) => ({
    ...p,
    avgLatencyMs: p.total ? Math.round(p.totalLatencyMs / p.total) : 0,
    successRatePct: p.total ? Math.round((p.success / p.total) * 1000) / 10 : 100,
  }));

  const failedCallsReport = logsArr
    .filter((l) => l.status === 'error' || Boolean(l.errorMessage))
    .slice(0, 40)
    .map((l) => ({
      timestamp: l.createdAt ? new Date(l.createdAt).toISOString() : '',
      apiName: l.apiName || '',
      model: l.model || l.endpoint || '',
      action: l.action || '',
      errorMessage: l.errorMessage || 'Execution failed',
      latencyMs: Number(l.latencyMs || 0),
    }));

  const mlAgentPerformanceAnalytics = {
    runs15Min,
    routine12AmRuns,
    aiProviderStats,
    failedCallsReport,
    remarksCoverageSheet: {
      aiCachedCommodities: aiCachedCount,
      whTotal: whTotalCnt,
      whAiUpdated: whAiDoneCnt,
      whPending: Math.max(0, whTotalCnt - whAiDoneCnt),
      shTotal: shTotalCnt,
      shAiUpdated: shAiDoneCnt,
      shPending: Math.max(0, shTotalCnt - shAiDoneCnt),
      manualSalesHeadNotes: whManualCnt,
    },
    recentRetrainAudit: Array.isArray(modelState?.retrainHistory) ? modelState.retrainHistory.slice(-15).reverse() : [],
  };

  return {
    success: true,
    generatedAt: new Date().toISOString(),
    warehouses: warehouseInventory.map((w) => w.warehouse),
    historicalBenchmarks: benchmarks,
    warehouseInventory,
    containersByStatus: containerRecords,
    statusCounts: {
      Loading: containerRecords.filter((c) => c.statusBucket === 'Loading').length,
      'In Transit': containerRecords.filter((c) => c.statusBucket === 'In Transit').length,
      Delivered: containerRecords.filter((c) => c.statusBucket === 'Delivered').length,
      Predicted: containerRecords.filter((c) => c.statusBucket === 'Predicted').length,
    },
    etaLearningAnalytics: {
      summary: etaSummary,
      optuna50Summary: etaOptunaSummary,
      learningCurve: etaLearningCurve,
      actualVsPredicted: deliveredContainerRows.slice(0, 20),
    },
    loadPlanLearningAnalytics,
    mlAgentPerformanceAnalytics,
  };
}
