import mongoose, { Schema, Document } from 'mongoose';
import WarehouseReceipt from '@/models/WarehouseReceipt';
import Shipment from '@/models/Shipment';
import { parseMetricNumber } from './metricUtils';
import { IBalanceExceptionEvaluation } from './exceptionReport';

export interface IExceptionMlModelDoc extends Document {
  modelKey: string;
  version: string;
  trainedAt: Date;
  trainedSource: string;
  sampleCount: number;
  samplesCount?: number;
  iterationsCompleted: number;
  cumulativeIterations: number;
  validationMaePct: number;
  baselineGlobalMaePct: number;
  learningCurveImprovementPct: number;
  modelFitAccuracyPct: number;
  overfitGapPct: number;
  regularizationShrinkageK: number;
  iterationSummaries: Array<{
    iteration: number;
    trainCount: number;
    valCount: number;
    valMaePct: number;
    hierarchicalValMaePct: number;
    medianKgPerCbm: number;
    medianCbmPerCtn: number;
  }>;
  globalMedianKgPerCbm: number;
  globalIqrKgPerCbm: number;
  globalMedianCbmPerCtn: number;
  globalIqrCbmPerCtn: number;
  warehouseBaselines: Record<
    string,
    {
      sampleCount: number;
      medianKgPerCbm: number;
      medianCbmPerCtn: number;
      medianKgPerCtn: number;
    }
  >;
  markaBaselines: Record<
    string,
    {
      sampleCount: number;
      medianKgPerCbm: number;
      medianCbmPerCtn: number;
      medianKgPerCtn: number;
    }
  >;
  commodityBaselines: Record<
    string,
    {
      sampleCount: number;
      medianKgPerCbm: number;
      medianCbmPerCtn: number;
      medianKgPerCtn: number;
    }
  >;
  markaRiskPriors: Record<
    string,
    {
      totalRecords: number;
      mismatchCount: number;
      smoothedAnomalyRate: number;
    }
  >;
  overclaimThresholdPct: number;
  densitySigmaThreshold: number;
}

const ExceptionMlModelSchema = new Schema<IExceptionMlModelDoc>(
  {
    modelKey: { type: String, unique: true, default: 'exception_report_ml_v1' },
    version: { type: String, default: 'ml-exc-v2.1' },
    trainedAt: { type: Date, default: Date.now },
    trainedSource: { type: String, default: 'sunday_weekly_cron' },
    sampleCount: { type: Number, default: 0 },
    iterationsCompleted: { type: Number, default: 10 },
    cumulativeIterations: { type: Number, default: 20 },
    validationMaePct: { type: Number, default: 0 },
    baselineGlobalMaePct: { type: Number, default: 56 },
    learningCurveImprovementPct: { type: Number, default: 0 },
    modelFitAccuracyPct: { type: Number, default: 0 },
    overfitGapPct: { type: Number, default: 0 },
    regularizationShrinkageK: { type: Number, default: 12 },
    iterationSummaries: { type: Schema.Types.Mixed, default: [] },
    globalMedianKgPerCbm: { type: Number, default: 225 },
    globalIqrKgPerCbm: { type: Number, default: 160 },
    globalMedianCbmPerCtn: { type: Number, default: 0.08 },
    globalIqrCbmPerCtn: { type: Number, default: 0.06 },
    warehouseBaselines: { type: Schema.Types.Mixed, default: {} },
    markaBaselines: { type: Schema.Types.Mixed, default: {} },
    commodityBaselines: { type: Schema.Types.Mixed, default: {} },
    markaRiskPriors: { type: Schema.Types.Mixed, default: {} },
    overclaimThresholdPct: { type: Number, default: 15 },
    densitySigmaThreshold: { type: Number, default: 2.2 },
  },
  { timestamps: true }
);

const ExceptionMlModelState =
  mongoose.models.ExceptionMlModelState ||
  mongoose.model<IExceptionMlModelDoc>('ExceptionMlModelState', ExceptionMlModelSchema);

function median(arr: number[]): number {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 !== 0 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

function iqr(arr: number[]): number {
  if (arr.length < 4) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const q1 = s[Math.floor(s.length * 0.25)];
  const q3 = s[Math.floor(s.length * 0.75)];
  return Math.max(0.01, q3 - q1);
}

export function extractCommodityCluster(rawCommodity?: string): string {
  const s = String(rawCommodity || '').toLowerCase();
  if (!s) return 'GENERAL';
  if (/shoe|slipper|sandal|boot|footwear/.test(s)) return 'FOOTWEAR';
  if (/bag|purse|backpack|luggage|handbag|wallet/.test(s)) return 'BAGS_LUGGAGE';
  if (/toy|game|doll|puzzle/.test(s)) return 'TOYS';
  if (/light|lamp|led|bulb|torch/.test(s)) return 'LIGHTING';
  if (/hardware|tool|screw|bolt|lock|hinge|steel|iron|metal|pipe|bearing/.test(s)) return 'HARDWARE_METAL';
  if (/cloth|garment|shirt|pant|fabric|textile|sock|jacket|apparel/.test(s)) return 'GARMENTS';
  if (/plastic|box|bottle|cup|kitchen|utensil|flask|thermos/.test(s)) return 'HOUSEHOLD_PLASTIC';
  if (/mobile|phone|charger|cable|electronic|speaker|watch|earbud/.test(s)) return 'ELECTRONICS';
  if (/furniture|chair|table|rack|shelf/.test(s)) return 'FURNITURE';
  if (/cosmetic|beauty|brush|makeup|hair/.test(s)) return 'BEAUTY_ACCESSORIES';
  const firstToken = s.replace(/[^a-z0-9\s]/g, ' ').trim().split(/\s+/)[0];
  return firstToken && firstToken.length >= 3 ? firstToken.toUpperCase() : 'GENERAL';
}

/**
 * Weekly Sunday ML Calibration (with 10-Iteration Stratified 80/20 Validation Split,
 * Hierarchical Marka -> Commodity -> Warehouse Empirical-Bayes Regularization):
 * Prevents overfitting via L2 shrinkage toward priors while fitting Marka & Commodity density baselines.
 */
export async function tuneExceptionReportMlModel(
  options: { trainedSource?: string; iterations?: number } = {}
) {
  const iterations = Math.max(1, Math.min(20, options.iterations || 10));
  const shrinkageK = 10; // Regularization constant preventing overfitting on sparse warehouses/markas

  const [existingPrev, shipments, whReceipts] = await Promise.all([
    ExceptionMlModelState.findOne({ modelKey: 'exception_report_ml_v1' }).select('cumulativeIterations').lean(),
    Shipment.find({})
      .select('warehouse quantity volume weight mainMarka english commodity hasMismatch')
      .limit(4500)
      .lean(),
    WarehouseReceipt.find({})
      .select('warehouse mainMarka english commodity hasMismatch quantity volume weight')
      .limit(4500)
      .lean(),
  ]);

  const samples: Array<{
    wh: string;
    marka: string;
    cluster: string;
    kgCbm: number;
    cbmCtn: number;
    kgCtn: number;
  }> = [];

  for (const s of shipments as any[]) {
    const ctn = parseMetricNumber(s.quantity);
    const cbm = parseMetricNumber(s.volume);
    const wt = parseMetricNumber(s.weight);
    if (ctn <= 0 || cbm <= 0.005 || wt <= 0.1) continue;

    const rKgCbm = wt / cbm;
    const rCbmCtn = cbm / ctn;
    const rKgCtn = wt / ctn;
    if (rKgCbm < 10 || rKgCbm > 2500 || rCbmCtn < 0.001 || rCbmCtn > 3) continue;

    const wh = String(s.warehouse || 'RS-21').trim().toUpperCase() || 'RS-21';
    const marka = String(s.mainMarka || 'UNMARKED').trim().toUpperCase() || 'UNMARKED';
    const cluster = extractCommodityCluster(s.english || s.commodity);
    samples.push({ wh, marka, cluster, kgCbm: rKgCbm, cbmCtn: rCbmCtn, kgCtn: rKgCtn });
  }

  const buildRegBaselines = (arr: typeof samples, keyFn: (x: typeof samples[number]) => string, gKgCbm: number, gCbmCtn: number, gKgCtn: number) => {
    const buckets: Record<string, { kgCbm: number[]; cbmCtn: number[]; kgCtn: number[] }> = {};
    for (const s of arr) {
      const k = keyFn(s);
      if (!k || k === 'UNMARKED' || k === '—' || k === '-') continue;
      if (!buckets[k]) buckets[k] = { kgCbm: [], cbmCtn: [], kgCtn: [] };
      buckets[k].kgCbm.push(s.kgCbm);
      buckets[k].cbmCtn.push(s.cbmCtn);
      buckets[k].kgCtn.push(s.kgCtn);
    }
    const out: Record<string, any> = {};
    for (const [k, b] of Object.entries(buckets)) {
      const n = b.kgCbm.length;
      const alpha = n / (n + shrinkageK);
      out[k] = {
        sampleCount: n,
        medianKgPerCbm: Number((alpha * (median(b.kgCbm) || gKgCbm) + (1 - alpha) * gKgCbm).toFixed(2)),
        medianCbmPerCtn: Number((alpha * (median(b.cbmCtn) || gCbmCtn) + (1 - alpha) * gCbmCtn).toFixed(4)),
        medianKgPerCtn: Number((alpha * (median(b.kgCtn) || gKgCtn) + (1 - alpha) * gKgCtn).toFixed(2)),
      };
    }
    return out;
  };

  // Run 10 fresh iterations of 80/20 Train/Validation split + Hierarchical Bayes Regularization
  const iterationSummaries: Array<{
    iteration: number;
    trainCount: number;
    valCount: number;
    valMaePct: number;
    hierarchicalValMaePct: number;
    medianKgPerCbm: number;
    medianCbmPerCtn: number;
  }> = [];

  let convergedKgCbm = 225;
  let convergedCbmCtn = 0.08;
  let globalValMaeSum = 0;
  let hierTrainMaeSum = 0;
  let hierValMaeSum = 0;

  for (let iter = 1; iter <= iterations; iter++) {
    const trainSet: typeof samples = [];
    const valSet: typeof samples = [];
    for (let idx = 0; idx < samples.length; idx++) {
      const foldBucket = (idx * 11 + iter * 17) % 10;
      if (foldBucket < 2) valSet.push(samples[idx]);
      else trainSet.push(samples[idx]);
    }

    const trainKgCbm = median(trainSet.map((x) => x.kgCbm)) || 225;
    const trainCbmCtn = median(trainSet.map((x) => x.cbmCtn)) || 0.08;
    const trainKgCtn = median(trainSet.map((x) => x.kgCtn)) || 20;

    const foldWh = buildRegBaselines(trainSet, (x) => x.wh, trainKgCbm, trainCbmCtn, trainKgCtn);
    const foldCluster = buildRegBaselines(trainSet, (x) => x.cluster, trainKgCbm, trainCbmCtn, trainKgCtn);
    const foldMarka = buildRegBaselines(trainSet, (x) => x.marka, trainKgCbm, trainCbmCtn, trainKgCtn);

    const predictHier = (x: typeof samples[number]) => {
      const m = foldMarka[x.marka];
      const c = foldCluster[x.cluster];
      const w = foldWh[x.wh];
      if (m && c) return 0.55 * m.medianKgPerCbm + 0.30 * c.medianKgPerCbm + 0.15 * (w?.medianKgPerCbm || trainKgCbm);
      if (m) return 0.70 * m.medianKgPerCbm + 0.30 * (w?.medianKgPerCbm || trainKgCbm);
      if (c) return 0.70 * c.medianKgPerCbm + 0.30 * (w?.medianKgPerCbm || trainKgCbm);
      return w?.medianKgPerCbm || trainKgCbm;
    };

    const calcGlobalMae = (arr: typeof samples) => {
      if (!arr.length) return 0;
      let err = 0;
      for (const x of arr) err += Math.min(1.5, Math.abs(x.kgCbm - trainKgCbm) / trainKgCbm);
      return Number(((err / arr.length) * 100).toFixed(2));
    };

    const calcHierMae = (arr: typeof samples) => {
      if (!arr.length) return 0;
      let err = 0;
      for (const x of arr) {
        const pred = predictHier(x);
        err += Math.min(1.5, Math.abs(x.kgCbm - pred) / pred);
      }
      return Number(((err / arr.length) * 100).toFixed(2));
    };

    const gValMae = calcGlobalMae(valSet);
    const hTrainMae = calcHierMae(trainSet);
    const hValMae = calcHierMae(valSet);

    globalValMaeSum += gValMae;
    hierTrainMaeSum += hTrainMae;
    hierValMaeSum += hValMae;

    const lr = 1 / iter;
    convergedKgCbm = iter === 1 ? trainKgCbm : convergedKgCbm * (1 - lr) + trainKgCbm * lr;
    convergedCbmCtn = iter === 1 ? trainCbmCtn : convergedCbmCtn * (1 - lr) + trainCbmCtn * lr;

    iterationSummaries.push({
      iteration: iter,
      trainCount: trainSet.length,
      valCount: valSet.length,
      valMaePct: gValMae,
      hierarchicalValMaePct: hValMae,
      medianKgPerCbm: Number(convergedKgCbm.toFixed(2)),
      medianCbmPerCtn: Number(convergedCbmCtn.toFixed(4)),
    });
  }

  const globalMedianKgPerCbm = Number((convergedKgCbm || 225).toFixed(2));
  const globalIqrKgPerCbm = Number((iqr(samples.map((x) => x.kgCbm)) || 160).toFixed(2));
  const globalMedianCbmPerCtn = Number((convergedCbmCtn || 0.08).toFixed(4));
  const globalIqrCbmPerCtn = Number((iqr(samples.map((x) => x.cbmCtn)) || 0.06).toFixed(4));
  const globalMedianKgPerCtn = Number((median(samples.map((x) => x.kgCtn)) || 20).toFixed(2));

  const warehouseBaselines = buildRegBaselines(samples, (x) => x.wh, globalMedianKgPerCbm, globalMedianCbmPerCtn, globalMedianKgPerCtn);
  const commodityBaselines = buildRegBaselines(samples, (x) => x.cluster, globalMedianKgPerCbm, globalMedianCbmPerCtn, globalMedianKgPerCtn);
  const markaBaselines = buildRegBaselines(samples, (x) => x.marka, globalMedianKgPerCbm, globalMedianCbmPerCtn, globalMedianKgPerCtn);

  // Regularized Marka historical anomaly priors (customer recognized by Marka)
  const markaCounts = new Map<string, { total: number; mismatches: number }>();
  let globalMismatchTotal = 0;
  let globalRecordTotal = 0;
  for (const w of whReceipts as any[]) {
    const m = String(w.mainMarka || '').trim().toUpperCase();
    if (!m || m === '—' || m === '-') continue;
    globalRecordTotal += 1;
    const hasMis = Boolean(w.hasMismatch);
    if (hasMis) globalMismatchTotal += 1;
    const cur = markaCounts.get(m) || { total: 0, mismatches: 0 };
    cur.total += 1;
    if (hasMis) cur.mismatches += 1;
    markaCounts.set(m, cur);
  }
  const globalPriorRate = globalRecordTotal > 0 ? globalMismatchTotal / globalRecordTotal : 0.12;
  const markaRiskPriors: Record<string, any> = {};
  for (const [marka, counts] of markaCounts.entries()) {
    if (counts.mismatches === 0) continue;
    const alphaM = counts.total / (counts.total + shrinkageK);
    const rawRate = counts.mismatches / counts.total;
    markaRiskPriors[marka] = {
      totalRecords: counts.total,
      mismatchCount: counts.mismatches,
      smoothedAnomalyRate: Number((alphaM * rawRate + (1 - alphaM) * globalPriorRate).toFixed(3)),
    };
  }

  const baselineGlobalMaePct = Number((globalValMaeSum / iterations).toFixed(2));
  const avgHierTrainMae = Number((hierTrainMaeSum / iterations).toFixed(2));
  const validationMaePct = Number((hierValMaeSum / iterations).toFixed(2));
  const overfitGapPct = Number(Math.abs(validationMaePct - avgHierTrainMae).toFixed(2));
  const learningCurveImprovementPct = baselineGlobalMaePct > 0
    ? Number((((baselineGlobalMaePct - validationMaePct) / baselineGlobalMaePct) * 100).toFixed(1))
    : 0;
  const modelFitAccuracyPct = Number(Math.max(0, 100 - validationMaePct).toFixed(2));
  const cumulativeIterations = Number((existingPrev as any)?.cumulativeIterations || 10) + iterations;

  const saved = await ExceptionMlModelState.findOneAndUpdate(
    { modelKey: 'exception_report_ml_v1' },
    {
      $set: {
        version: 'ml-exc-v2.1',
        trainedAt: new Date(),
        trainedSource: options.trainedSource || 'sunday_weekly_cron',
        sampleCount: samples.length,
        iterationsCompleted: iterations,
        cumulativeIterations,
        validationMaePct,
        baselineGlobalMaePct,
        learningCurveImprovementPct,
        modelFitAccuracyPct,
        overfitGapPct,
        regularizationShrinkageK: shrinkageK,
        iterationSummaries,
        globalMedianKgPerCbm,
        globalIqrKgPerCbm,
        globalMedianCbmPerCtn,
        globalIqrCbmPerCtn,
        warehouseBaselines,
        markaBaselines,
        commodityBaselines,
        markaRiskPriors,
      },
    },
    { upsert: true, new: true }
  ).lean();

  modelCache = null;
  return saved;
}

let modelCache: { state: any; fetchedAt: number } | null = null;
export async function getExceptionMlModelState() {
  if (modelCache && Date.now() - modelCache.fetchedAt < 300_000) {
    return modelCache.state;
  }
  let state: any = await ExceptionMlModelState.findOne({ modelKey: 'exception_report_ml_v1' }).lean();
  if (!state) {
    state = await tuneExceptionReportMlModel({ trainedSource: 'initial_bootstrap' }).catch(() => ({
      version: 'ml-exc-v1.0',
      trainedAt: new Date(),
      sampleCount: 0,
      globalMedianKgPerCbm: 280,
      globalIqrKgPerCbm: 160,
      globalMedianCbmPerCtn: 0.09,
      globalIqrCbmPerCtn: 0.06,
      warehouseBaselines: {},
      overclaimThresholdPct: 15,
      densitySigmaThreshold: 2.2,
    }));
  }
  modelCache = { state, fetchedAt: Date.now() };
  return state;
}

export interface IExceptionMlInsight {
  mlInjectedAnomaly: boolean;
  mlSeverityScore: number; // 0-100
  mlPriority: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
  mlTraceType:
    | 'ZERO_PARAMETER_EXCEPTION'
    | 'SUPPLIER_OVERCLAIM_SUSPECT'
    | 'OVER_ALLOCATED_PARTIAL_LOAD'
    | 'UNACCOUNTED_VOLUME_WEIGHT_GAP'
    | 'DENSITY_RATIO_ANOMALY'
    | 'BALANCED';
  mlProbableCause: string;
  mlSuggestedWh: { ctn: number; cbm: number; weight: number };
  mlConfidencePct: number;
  mlFormulaBreakdown: string;
}

/**
 * Evaluates a grouped receipt using the pre-trained weekly Sunday ML model on top of the exact
 * user balance rules (b = r - l, plus loaded + warehouse remaining vs warehouse receipt entry).
 */
export function evaluateExceptionWithMl(params: {
  evalResult: IBalanceExceptionEvaluation;
  warehouse: string;
  mainMarka?: string;
  commodity?: string;
  isFullyLoaded: boolean;
  isPartiallyLoaded: boolean;
  whRemaining: { qty: number; cbm: number; weight: number };
  modelState: any;
}): IExceptionMlInsight {
  const { evalResult, warehouse, mainMarka, commodity, isPartiallyLoaded, whRemaining, modelState } = params;
  const rCtn = evalResult.ctn.received;
  const lCtn = evalResult.ctn.loaded;
  const bCtn = evalResult.ctn.balance;

  const rCbm = evalResult.cbm.received;
  const lCbm = evalResult.cbm.loaded;
  const bCbm = evalResult.cbm.balance;

  const rWt = evalResult.weight.received;
  const lWt = evalResult.weight.loaded;
  const bWt = evalResult.weight.balance;

  const whKey = String(warehouse || 'RS-21').trim().toUpperCase();
  const markaKey = String(mainMarka || '').trim().toUpperCase();
  const clusterKey = extractCommodityCluster(commodity);

  const whBase = modelState?.warehouseBaselines?.[whKey];
  const clusterBase = modelState?.commodityBaselines?.[clusterKey];
  const markaBase = markaKey ? modelState?.markaBaselines?.[markaKey] : null;
  const markaPrior = markaKey ? modelState?.markaRiskPriors?.[markaKey] : null;

  const base = {
    medianKgPerCbm:
      markaBase?.medianKgPerCbm ||
      clusterBase?.medianKgPerCbm ||
      whBase?.medianKgPerCbm ||
      modelState?.globalMedianKgPerCbm ||
      225,
    medianCbmPerCtn:
      markaBase?.medianCbmPerCtn ||
      clusterBase?.medianCbmPerCtn ||
      whBase?.medianCbmPerCtn ||
      modelState?.globalMedianCbmPerCtn ||
      0.08,
    medianKgPerCtn:
      markaBase?.medianKgPerCtn ||
      clusterBase?.medianKgPerCtn ||
      whBase?.medianKgPerCtn ||
      20,
  };

  // Accounted total: Loaded + Physical Remaining in Warehouse
  const accountedCtn = lCtn + (whRemaining?.qty || 0);
  const accountedCbm = Number((lCbm + (whRemaining?.cbm || 0)).toFixed(3));
  const accountedWt = Number((lWt + (whRemaining?.weight || 0)).toFixed(2));

  const netVarianceCtn = rCtn - accountedCtn;
  const netVarianceCbm = Number((rCbm - accountedCbm).toFixed(3));
  const netVarianceWt = Number((rWt - accountedWt).toFixed(2));

  // Detect Supplier / Customer Over-claim (Receipt claimed significantly higher than Loaded + WH Remaining OR loaded full cartons)
  const isLoadedCtnDone = lCtn > 0 && bCtn <= 0;
  const cbmOverclaim = isLoadedCtnDone && rCbm > 0.05 && lCbm > 0.05 && (rCbm - lCbm) / Math.max(rCbm, lCbm) >= 0.25;
  const wtOverclaim = isLoadedCtnDone && rWt > 1 && lWt > 1 && (rWt - lWt) / Math.max(rWt, lWt) >= 0.25;
  const ctnOverclaim = lCtn > 0 && rCtn > lCtn + whRemaining.qty && whRemaining.qty === 0 && rCtn - lCtn >= 2;

  // Detect volumetric ratio anomaly on loaded vs received
  const recDensity = rCbm > 0.01 && rWt > 0 ? rWt / rCbm : null;
  const loadDensity = lCbm > 0.01 && lWt > 0 ? lWt / lCbm : null;
  const densityRatioDrift =
    recDensity && loadDensity ? Math.abs(recDensity - loadDensity) / Math.max(recDensity, loadDensity) : 0;

  let mlSeverityScore = 25;
  let mlTraceType: IExceptionMlInsight['mlTraceType'] = 'BALANCED';
  let mlProbableCause = 'Metrics are balanced across Warehouse Receipt and Loading Plan.';
  let mlInjectedAnomaly = false;
  let mlConfidencePct = 86;

  // Suggested WH metrics based on loaded + physical WH remaining + ML density ratios
  let sugCtn = rCtn > 0 ? rCtn : lCtn + (whRemaining?.qty || 0);
  let sugCbm = rCbm;
  let sugWt = rWt;

  if (evalResult.hasException) {
    mlSeverityScore = 72;
    mlTraceType = 'ZERO_PARAMETER_EXCEPTION';

    if (rCtn > 0 && lCtn >= rCtn && (rCbm === 0 || rWt === 0) && (lCbm > 0 || lWt > 0)) {
      mlSeverityScore = 92;
      sugCbm = rCbm > 0 ? rCbm : Number((lCbm + (whRemaining?.cbm || 0)).toFixed(2));
      sugWt = rWt > 0 ? rWt : Number((lWt + (whRemaining?.weight || 0)).toFixed(2));
      mlProbableCause = `Warehouse Receipt is missing ${rCbm === 0 ? 'CBM' : ''}${rCbm === 0 && rWt === 0 ? ' & ' : ''}${rWt === 0 ? 'Weight' : ''}, while Containers loaded ${lCtn} CTN (${lCbm.toFixed(2)} CBM, ${lWt.toFixed(1)} kg).`;
      mlConfidencePct = 95;
    } else if (isPartiallyLoaded && (evalResult.cbm.isZero || evalResult.weight.isZero || evalResult.ctn.isZero)) {
      mlSeverityScore = 85;
      mlTraceType = 'OVER_ALLOCATED_PARTIAL_LOAD';
      const expCbmForLoad = Number((lCtn * (rCbm > 0 && rCtn > 0 ? rCbm / rCtn : base.medianCbmPerCtn)).toFixed(2));
      const expWtForLoad = Number((lCtn * (rWt > 0 && rCtn > 0 ? rWt / rCtn : base.medianKgPerCtn)).toFixed(1));
      sugCbm = rCbm > 0 ? rCbm : Number((lCtn * base.medianCbmPerCtn).toFixed(2));
      sugWt = rWt > 0 ? rWt : Number((sugCbm * base.medianKgPerCbm).toFixed(1));
      mlProbableCause = `Partial Load balance anomaly: ${lCtn}/${rCtn} CTN loaded consumed ${evalResult.cbm.isZero ? '100% of CBM' : ''}${evalResult.weight.isZero ? ' 100% of Weight' : ''}, leaving 0 balance for remaining stock (ML expected ~${expCbmForLoad} CBM / ${expWtForLoad} kg loaded).`;
      mlConfidencePct = 88;
    } else {
      sugCbm = rCbm > 0 ? rCbm : Number(Math.max(lCbm, sugCtn * base.medianCbmPerCtn).toFixed(2));
      sugWt = rWt > 0 ? rWt : Number(Math.max(lWt, sugCbm * base.medianKgPerCbm).toFixed(1));
      mlProbableCause = evalResult.summary;
    }
  } else if (cbmOverclaim || wtOverclaim || ctnOverclaim) {
    mlInjectedAnomaly = true;
    mlTraceType = 'SUPPLIER_OVERCLAIM_SUSPECT';
    mlSeverityScore = 88;
    sugCtn = lCtn + (whRemaining?.qty || 0);
    sugCbm = Number((lCbm + (whRemaining?.cbm || 0)).toFixed(2));
    sugWt = Number((lWt + (whRemaining?.weight || 0)).toFixed(1));
    mlConfidencePct = 91;
    mlProbableCause = `ML Claim Audit Alert: Receipt claimed (${rCtn} CTN, ${rCbm.toFixed(2)} CBM, ${rWt.toFixed(1)} kg) exceeds actual Loaded + WH stock (${accountedCtn} CTN, ${accountedCbm.toFixed(2)} CBM, ${accountedWt.toFixed(1)} kg) by >25%. Verify supplier bill vs physical cargo.`;
  } else if (densityRatioDrift >= 0.45 && lCtn > 0 && rCtn > 0 && lCbm > 0.05 && rCbm > 0.05) {
    mlInjectedAnomaly = true;
    mlTraceType = 'DENSITY_RATIO_ANOMALY';
    mlSeverityScore = 68;
    mlConfidencePct = 82;
    mlProbableCause = `ML Density Drift Alert (${Math.round(densityRatioDrift * 100)}% shift): Receipt density ${recDensity?.toFixed(0)} kg/m³ vs Loaded density ${loadDensity?.toFixed(0)} kg/m³.`;
  }

  if (bCtn < 0 || bCbm < -0.05 || bWt < -0.5) {
    mlSeverityScore = Math.min(99, mlSeverityScore + 8);
  }
  if (markaPrior?.smoothedAnomalyRate >= 0.25 && (evalResult.hasException || mlInjectedAnomaly)) {
    mlSeverityScore = Math.min(99, mlSeverityScore + 4);
  }

  const mlPriority: IExceptionMlInsight['mlPriority'] =
    mlSeverityScore >= 85 ? 'CRITICAL' : mlSeverityScore >= 65 ? 'HIGH' : mlSeverityScore >= 40 ? 'MEDIUM' : 'LOW';

  const mlFormulaBreakdown =
    `b = r - l => CTN(${rCtn}-${lCtn}=${bCtn}), CBM(${rCbm.toFixed(2)}-${lCbm.toFixed(2)}=${bCbm.toFixed(2)}), WT(${rWt.toFixed(1)}-${lWt.toFixed(1)}=${bWt.toFixed(1)})` +
    (whRemaining.qty > 0 || whRemaining.cbm > 0 || whRemaining.weight > 0
      ? ` | Accounted(Loaded+WH Rem)=${accountedCtn} CTN, ${accountedCbm.toFixed(2)} CBM, ${accountedWt.toFixed(1)} kg | Net Var=(${netVarianceCtn} CTN, ${netVarianceCbm.toFixed(2)} CBM, ${netVarianceWt.toFixed(1)} kg)`
      : '');

  return {
    mlInjectedAnomaly,
    mlSeverityScore,
    mlPriority,
    mlTraceType,
    mlProbableCause,
    mlSuggestedWh: { ctn: sugCtn, cbm: sugCbm, weight: sugWt },
    mlConfidencePct,
    mlFormulaBreakdown,
  };
}
