import { parseMetricNumber } from './metricUtils.ts';
import { reconcileInventoryItem } from './inventoryReconciliation.ts';

export type MetricStatus = 'MATCHED' | 'EXCESS' | 'SHORTAGE';

export type ZeroExceptionType =
  | 'ZERO_CTN'             // CTN is 0, but CBM and Weight are > 0
  | 'ZERO_CBM'             // CBM is 0, but CTN and Weight are > 0
  | 'ZERO_WEIGHT'          // Weight is 0, but CTN and CBM are > 0
  | 'ZERO_CTN_WEIGHT'      // CTN and Weight are 0, but CBM is > 0
  | 'ZERO_CTN_CBM'         // CTN and CBM are 0, but Weight is > 0
  | 'ZERO_CBM_WEIGHT';     // CBM and Weight are 0, but CTN is > 0

export type ExceptionCategory =
  | 'ZERO_CTN_EXCEPTION'
  | 'ZERO_CBM_EXCEPTION'
  | 'ZERO_WEIGHT_EXCEPTION'
  | 'ZERO_CTN_WEIGHT_EXCEPTION'
  | 'ZERO_CTN_CBM_EXCEPTION'
  | 'ZERO_CBM_WEIGHT_EXCEPTION'
  | 'ZERO_METRIC_EXCEPTION'
  | 'CARTON_CBM_MATCH_WEIGHT_MISMATCH'     // Cartons & CBM match, but Weight is higher/lower
  | 'CBM_WEIGHT_MATCH_CARTON_MISMATCH'     // CBM & Weight match, but Cartons are higher/lower
  | 'CARTON_WEIGHT_MATCH_CBM_MISMATCH'     // Cartons & Weight match, but CBM is higher/lower
  | 'CARTON_MATCH_CBM_WEIGHT_MISMATCH'     // Cartons match, but both CBM & Weight mismatch
  | 'CARTON_MATCH_CBM_MISMATCH'            // Cartons match, CBM mismatch, Weight matches
  | 'CARTON_MATCH_WEIGHT_MISMATCH'         // Cartons match, Weight mismatch, CBM matches
  | 'CBM_MATCH_CARTON_WEIGHT_MISMATCH'     // CBM matches, both Cartons & Weight mismatch
  | 'CBM_MATCH_CARTON_MISMATCH'            // CBM matches, Cartons mismatch, Weight matches
  | 'CBM_MATCH_WEIGHT_MISMATCH'            // CBM matches, Weight mismatch, Cartons match
  | 'WEIGHT_MATCH_CARTON_CBM_MISMATCH'     // Weight matches, both Cartons & CBM mismatch
  | 'EXCESS_LOADED_CARTONS'                // Cartons loaded > received (CBM & Weight match)
  | 'SHORTAGE_LOADED_CARTONS'              // Cartons loaded < received (CBM & Weight match)
  | 'ALL_METRICS_MISMATCH'                 // All 3 (Carton, CBM, Weight) differ
  | 'OVERLOADED'
  | 'OVERLOADED_NEGATIVE_BALANCE'
  | 'UNACCOUNTED_STOCK_POSITIVE_VARIANCE'
  | 'UNIT_RATIO_MISMATCH'
  | 'FULLY_LOADED'
  | 'PARTLY_LOADED'
  | 'INVALID_RECEIVED_METRICS';

export interface IExceptionMetricComparison {
  received: number;
  loaded: number;
  diff: number;          // loaded - received
  status: MetricStatus;  // MATCHED | EXCESS | SHORTAGE
  isMatched: boolean;
}

export interface IZeroDiscrepancyCheck {
  hasZeroException: boolean;
  type?: ZeroExceptionType;
  category?: ExceptionCategory;
  label?: string;
  detail?: string;
}

export interface IExceptionEvaluation {
  carton: IExceptionMetricComparison;
  cbm: IExceptionMetricComparison;
  weight: IExceptionMetricComparison;
  category: ExceptionCategory;
  categoryLabel: string;
  categoryGroup: string;
  isFullyMatched: boolean;
  hasMismatch: boolean;
  hasZeroException: boolean;
  zeroExceptionDetails?: {
    side: 'WAREHOUSE' | 'LOADING_PLAN' | 'BOTH';
    type: ZeroExceptionType;
    label: string;
    description: string;
  };
  summary: string;
}

/**
 * Checks whether a given (ctn, cbm, weight) triplet satisfies the Container Exception Rule.
 *
 * RULE (All Permutations & Combinations):
 * - All 3 zero     (0, 0, 0)    => NOT an exception — empty entry, remove from report.
 * - All 3 non-zero (>0, >0, >0) => NOT an exception — fully matched.
 * - ANY mix (at least 1 zero AND at least 1 non-zero) => EXCEPTION.
 *
 * That covers all 6 exception permutations:
 *   (0,>0,>0)  Zero CTN  — CBM & Weight present
 *   (>0,0,>0)  Zero CBM  — CTN & Weight present
 *   (>0,>0,0)  Zero Wt   — CTN & CBM present
 *   (0,0,>0)   Only Wt   — CTN & CBM both zero
 *   (0,>0,0)   Only CBM  — CTN & Weight both zero
 *   (>0,0,0)   Only CTN  — CBM & Weight both zero
 */
export const ZERO_TOLERANCE = 0.001;

export function isMetricZero(value: number | string | undefined): boolean {
  return Math.abs(parseMetricNumber(value)) < ZERO_TOLERANCE;
}

export function checkZeroDiscrepancy(ctn: number, cbm: number, weight: number): IZeroDiscrepancyCheck {
  const values = { ctn: parseMetricNumber(ctn), cbm: parseMetricNumber(cbm), weight: parseMetricNumber(weight) };
  const keys = Object.keys(values) as Array<keyof typeof values>;
  const zeroKeys = keys.filter((key) => isMetricZero(values[key]));
  if (zeroKeys.length === 0 || zeroKeys.length === 3) return { hasZeroException: false };

  const nonZeroKeys = keys.filter((key) => !isMetricZero(values[key]));
  const zeroLabel = zeroKeys.map((key) => key.toUpperCase()).join(' & ');
  const nonZeroDescription = nonZeroKeys.map((key) => `${key.toUpperCase()} ${values[key]}`).join(', ');
  const typeByZeros: Record<string, ZeroExceptionType> = {
    CTN: 'ZERO_CTN', CBM: 'ZERO_CBM', WEIGHT: 'ZERO_WEIGHT',
    'CTN & CBM': 'ZERO_CTN_CBM', 'CTN & WEIGHT': 'ZERO_CTN_WEIGHT', 'CBM & WEIGHT': 'ZERO_CBM_WEIGHT',
  };
  const categoryByZeros: Record<string, ExceptionCategory> = {
    CTN: 'ZERO_CTN_EXCEPTION', CBM: 'ZERO_CBM_EXCEPTION', WEIGHT: 'ZERO_WEIGHT_EXCEPTION',
    'CTN & CBM': 'ZERO_CTN_CBM_EXCEPTION', 'CTN & WEIGHT': 'ZERO_CTN_WEIGHT_EXCEPTION', 'CBM & WEIGHT': 'ZERO_CBM_WEIGHT_EXCEPTION',
  };
  return {
    hasZeroException: true,
    type: typeByZeros[zeroLabel] || 'ZERO_METRIC_EXCEPTION',
    category: categoryByZeros[zeroLabel] || 'ZERO_METRIC_EXCEPTION',
    label: `Zero ${zeroLabel}`,
    detail: `${zeroLabel} balance is zero, but ${nonZeroDescription} remains.`,
  };
}

function legacyCheckZeroDiscrepancy(ctn: number, cbm: number, weight: number): IZeroDiscrepancyCheck {
  const isCtnZero    = ctn <= 0;
  const isCbmZero    = Math.abs(cbm) <= 0.0001;
  const isWeightZero = Math.abs(weight) <= 0.001;

  const zeroCount    = (isCtnZero ? 1 : 0) + (isCbmZero ? 1 : 0) + (isWeightZero ? 1 : 0);

  // All zero (0,0,0) or all non-zero (>0,>0,>0) => NOT an exception
  if (zeroCount === 0 || zeroCount === 3) {
    return { hasZeroException: false };
  }

  // ── Exactly 2 zeros, 1 non-zero ───────────────────────────────────────────
  if (zeroCount === 2) {
    if (!isCtnZero) {
      return {
        hasZeroException: true,
        type: 'ZERO_CBM_WEIGHT',
        category: 'ZERO_CBM_WEIGHT_EXCEPTION',
        label: 'Zero CBM & Weight (Only CTN > 0)',
        detail: `Only Cartons (${ctn}) are entered; CBM and Weight are both 0.`,
      };
    }
    if (!isCbmZero) {
      return {
        hasZeroException: true,
        type: 'ZERO_CTN_WEIGHT',
        category: 'ZERO_CTN_WEIGHT_EXCEPTION',
        label: 'Zero CTN & Weight (Only CBM > 0)',
        detail: `Only CBM (${cbm.toFixed(2)}) is entered; CTN and Weight are both 0.`,
      };
    }
    // !isWeightZero
    return {
      hasZeroException: true,
      type: 'ZERO_CTN_CBM',
      category: 'ZERO_CTN_CBM_EXCEPTION',
      label: 'Zero CTN & CBM (Only Weight > 0)',
      detail: `Only Weight (${weight.toFixed(1)} kg) is entered; CTN and CBM are both 0.`,
    };
  }

  // ── Exactly 1 zero, 2 non-zero ────────────────────────────────────────────
  // ALL single-zero combinations are exceptions (CTN=0, CBM=0, or Weight=0)
  if (isCtnZero) {
    return {
      hasZeroException: true,
      type: 'ZERO_CTN',
      category: 'ZERO_CTN_EXCEPTION',
      label: 'Zero CTN (CBM & Weight > 0)',
      detail: `Cartons are 0, but CBM (${cbm.toFixed(2)}) and Weight (${weight.toFixed(1)} kg) are present.`,
    };
  }
  if (isCbmZero) {
    return {
      hasZeroException: true,
      type: 'ZERO_CBM',
      category: 'ZERO_CBM_EXCEPTION',
      label: 'Zero CBM (CTN & Weight > 0)',
      detail: `CBM is 0, but Cartons (${ctn}) and Weight (${weight.toFixed(1)} kg) are present.`,
    };
  }
  // isWeightZero
  return {
    hasZeroException: true,
    type: 'ZERO_WEIGHT',
    category: 'ZERO_WEIGHT_EXCEPTION',
    label: 'Zero Weight (CTN & CBM > 0)',
    detail: `Weight is 0, but Cartons (${ctn}) and CBM (${cbm.toFixed(2)}) are present.`,
  };
}

/**
 * Evaluates discrepancies between Loaded cargo and Received warehouse stock.
 * Formula: Diff = Loaded - Received
 * 
 * Rules:
 * 1. Zero Exception Check:
 *    If either Received or Loaded metrics have partial zero values (1 or 2 are zero while others are non-zero),
 *    an immediate EXCEPTION is raised under categoryGroup 'Zero Metric Discrepancy'.
 * 2. If no zero exception exists:
 *    - If cartonDiff === 0 && Math.abs(cbmDiff) <= 0.005 && Math.abs(weightDiff) <= 0.05 => FULLY MATCHED
 *    - If any metric differs => Mismatch detected and classified into distinct exception categories.
 */
export function evaluateMetricsMismatch(
  receivedQty: number | string | undefined,
  loadedQty: number | string | undefined,
  receivedCbm: number | string | undefined,
  loadedCbm: number | string | undefined,
  receivedWeight: number | string | undefined,
  loadedWeight: number | string | undefined
): IExceptionEvaluation {
  const received = {
    ctn: Math.max(0, parseMetricNumber(receivedQty)),
    cbm: Math.max(0, parseMetricNumber(receivedCbm)),
    weight: Math.max(0, parseMetricNumber(receivedWeight)),
  };
  const loaded = {
    ctn: Math.max(0, parseMetricNumber(loadedQty)),
    cbm: Math.max(0, parseMetricNumber(loadedCbm)),
    weight: Math.max(0, parseMetricNumber(loadedWeight)),
  };
  const remaining = {
    ctn: round3(received.ctn - loaded.ctn),
    cbm: round3(received.cbm - loaded.cbm),
    weight: round3(received.weight - loaded.weight),
  };
  const remainingZero = checkZeroDiscrepancy(remaining.ctn, remaining.cbm, remaining.weight);
  const hasLoadedCargo = Object.values(loaded).some((value) => value > ZERO_TOLERANCE);
  const zeroException = hasLoadedCargo && remainingZero.hasZeroException;
  const details = remainingZero;
  const metric = (r: number, l: number, b: number): IExceptionMetricComparison => ({
    received: r, loaded: l, diff: b, status: 'MATCHED', isMatched: true,
  });
  const isFullyMatched = !zeroException;
  return {
    carton: metric(received.ctn, loaded.ctn, remaining.ctn),
    cbm: metric(received.cbm, loaded.cbm, remaining.cbm),
    weight: metric(received.weight, loaded.weight, remaining.weight),
    category: details.category || 'ZERO_METRIC_EXCEPTION',
    categoryLabel: details.label || 'Balanced units',
    categoryGroup: zeroException ? 'Zero Metric Discrepancy' : 'Matched',
    isFullyMatched,
    hasMismatch: zeroException,
    hasZeroException: zeroException,
    zeroExceptionDetails: zeroException ? {
      side: 'LOADING_PLAN',
      type: details.type || 'ZERO_WEIGHT',
      label: details.label || 'Zero-unit mismatch',
      description: details.detail || 'One or more units are zero while another remains non-zero.',
    } : undefined,
    summary: zeroException
      ? details.detail || 'Zero-unit mismatch.'
      : 'All three received and remaining units are synchronized.',
  };
}

function legacyEvaluateMetricsMismatch(
  receivedQty: number | string | undefined,
  loadedQty: number | string | undefined,
  receivedCbm: number | string | undefined,
  loadedCbm: number | string | undefined,
  receivedWeight: number | string | undefined,
  loadedWeight: number | string | undefined
): IExceptionEvaluation {
  // 1. Parse Carton / Quantity
  const rQty = Math.max(0, parseInt(String(receivedQty || 0), 10) || 0);
  const lQty = Math.max(0, parseInt(String(loadedQty || 0), 10) || 0);
  const cartonDiff = lQty - rQty;
  const isCartonMatched = cartonDiff === 0;
  const cartonStatus: MetricStatus = isCartonMatched ? 'MATCHED' : (cartonDiff > 0 ? 'EXCESS' : 'SHORTAGE');

  // 2. Parse CBM (Volume)
  const rCbm = Math.max(0, parseMetricNumber(receivedCbm));
  const lCbm = Math.max(0, parseMetricNumber(loadedCbm));
  const rawCbmDiff = lCbm - rCbm;
  const cbmDiff = Number(rawCbmDiff.toFixed(3));
  const isCbmMatched = Math.abs(cbmDiff) <= 0.005;
  const cbmStatus: MetricStatus = isCbmMatched ? 'MATCHED' : (cbmDiff > 0 ? 'EXCESS' : 'SHORTAGE');

  // 3. Parse Gross Weight (KG)
  const rWeight = Math.max(0, parseMetricNumber(receivedWeight));
  const lWeight = Math.max(0, parseMetricNumber(loadedWeight));
  const rawWeightDiff = lWeight - rWeight;
  const weightDiff = Number(rawWeightDiff.toFixed(2));
  const isWeightMatched = Math.abs(weightDiff) <= 0.05;
  const weightStatus: MetricStatus = isWeightMatched ? 'MATCHED' : (weightDiff > 0 ? 'EXCESS' : 'SHORTAGE');

  // Check Zero Discrepancy on both sides
  const recZero = checkZeroDiscrepancy(rQty, rCbm, rWeight);
  const loadZero = checkZeroDiscrepancy(lQty, lCbm, lWeight);
  const hasZeroException = recZero.hasZeroException || loadZero.hasZeroException;

  let zeroExceptionDetails: IExceptionEvaluation['zeroExceptionDetails'] = undefined;
  if (hasZeroException) {
    if (recZero.hasZeroException && loadZero.hasZeroException) {
      zeroExceptionDetails = {
        side: 'BOTH',
        type: recZero.type || loadZero.type || 'ZERO_WEIGHT',
        label: `Warehouse: ${recZero.label} | Loaded: ${loadZero.label}`,
        description: `Both Warehouse Entry (${recZero.detail}) and Loading Plan (${loadZero.detail}) have zero-metric exceptions.`,
      };
    } else if (recZero.hasZeroException) {
      zeroExceptionDetails = {
        side: 'WAREHOUSE',
        type: recZero.type || 'ZERO_WEIGHT',
        label: `Warehouse: ${recZero.label}`,
        description: `Warehouse Entry: ${recZero.detail}`,
      };
    } else {
      zeroExceptionDetails = {
        side: 'LOADING_PLAN',
        type: loadZero.type || 'ZERO_WEIGHT',
        label: `Loading Plan: ${loadZero.label}`,
        description: `Loading Plan Entry: ${loadZero.detail}`,
      };
    }
  }

  // Full Match Check (Only non-matched will be shown in Exception Report)
  // If either side has a zero discrepancy, it CANNOT be considered fully matched!
  const isFullyMatched = !hasZeroException && isCartonMatched && isCbmMatched && isWeightMatched;
  const hasMismatch = !isFullyMatched;

  // Category Classification
  let category: ExceptionCategory = 'ALL_METRICS_MISMATCH';
  let categoryLabel = 'Multi-Metric Mismatch';
  let categoryGroup = 'Multi-Metric Mismatch';
  let summary = '';

  if (hasZeroException && zeroExceptionDetails) {
    category = (recZero.category || loadZero.category || 'ZERO_METRIC_EXCEPTION');
    categoryGroup = 'Zero Metric Discrepancy';
    categoryLabel = zeroExceptionDetails.label;
    summary = `${zeroExceptionDetails.description} (Requires Sales Head to alter entry).`;
  } else if (isFullyMatched) {
    category = 'EXCESS_LOADED_CARTONS'; // Fallback
    categoryLabel = 'Fully Matched (पूर्णतया मेल)';
    categoryGroup = 'Matched';
    summary = 'All Carton, CBM and Weight parameters match exactly.';
  } else if (isCartonMatched && isCbmMatched && !isWeightMatched) {
    // Cartons & CBM match, but Weight is higher/lower
    category = 'CARTON_CBM_MATCH_WEIGHT_MISMATCH';
    categoryGroup = 'Carton & CBM Matched, Weight Mismatch';
    const sign = weightDiff > 0 ? `+${weightDiff.toFixed(1)}` : `${weightDiff.toFixed(1)}`;
    categoryLabel = `Carton & CBM Matched | Weight ${sign} kg (${weightStatus === 'EXCESS' ? 'ज्यादा वेट' : 'कम वेट'})`;
    summary = `${rQty} Cartons & ${rCbm.toFixed(2)} CBM match, but Weight differs by ${sign} kg.`;
  } else if (!isCartonMatched && isCbmMatched && isWeightMatched) {
    // CBM & Weight match, but Cartons are higher/lower
    category = 'CBM_WEIGHT_MATCH_CARTON_MISMATCH';
    categoryGroup = 'CBM & Weight Matched, Carton Mismatch';
    const sign = cartonDiff > 0 ? `+${cartonDiff}` : `${cartonDiff}`;
    categoryLabel = `CBM & Weight Matched | Cartons ${sign} CTN (${cartonStatus === 'EXCESS' ? 'ज्यादा कार्टन' : 'कम कार्टन'})`;
    summary = `${rCbm.toFixed(2)} CBM & ${rWeight.toFixed(1)} kg match, but Cartons differ by ${sign} CTN.`;
  } else if (isCartonMatched && !isCbmMatched && isWeightMatched) {
    // Cartons & Weight match, but CBM is higher/lower
    category = 'CARTON_WEIGHT_MATCH_CBM_MISMATCH';
    categoryGroup = 'Carton & Weight Matched, CBM Mismatch';
    const sign = cbmDiff > 0 ? `+${cbmDiff.toFixed(2)}` : `${cbmDiff.toFixed(2)}`;
    categoryLabel = `Carton & Weight Matched | CBM ${sign} m³ (${cbmStatus === 'EXCESS' ? 'ज्यादा CBM' : 'कम CBM'})`;
    summary = `${rQty} Cartons & ${rWeight.toFixed(1)} kg match, but CBM differs by ${sign} m³.`;
  } else if (isCartonMatched && !isCbmMatched && !isWeightMatched) {
    // Cartons match, but both CBM and Weight mismatch
    category = 'CARTON_MATCH_CBM_WEIGHT_MISMATCH';
    categoryGroup = 'Carton Matched, CBM/Weight Mismatch';
    categoryLabel = 'Carton Matched | CBM & Weight Mismatch (कार्टन पूरे, CBM और वेट मिसमैच)';
    summary = `${rQty} Cartons fully matched, but CBM (${cbmDiff > 0 ? '+' : ''}${cbmDiff.toFixed(2)}) and Weight (${weightDiff > 0 ? '+' : ''}${weightDiff.toFixed(1)} kg) mismatched.`;
  } else if (isCbmMatched && !isCartonMatched && !isWeightMatched) {
    // CBM matches, but both Cartons and Weight mismatch
    category = 'CBM_MATCH_CARTON_WEIGHT_MISMATCH';
    categoryGroup = 'CBM Matched, Carton/Weight Mismatch';
    categoryLabel = 'CBM Matched | Carton & Weight Mismatch (CBM पूरे, कार्टन और वेट मिसमैच)';
    summary = `${rCbm.toFixed(2)} CBM fully matched, but Cartons (${cartonDiff > 0 ? '+' : ''}${cartonDiff}) and Weight (${weightDiff > 0 ? '+' : ''}${weightDiff.toFixed(1)} kg) mismatched.`;
  } else if (isWeightMatched && !isCartonMatched && !isCbmMatched) {
    // Weight matches, but both Cartons and CBM mismatch
    category = 'WEIGHT_MATCH_CARTON_CBM_MISMATCH';
    categoryGroup = 'Weight Matched, Carton/CBM Mismatch';
    categoryLabel = 'Weight Matched | Carton & CBM Mismatch (वेट पूरा, कार्टन और CBM मिसमैच)';
    summary = `${rWeight.toFixed(1)} kg fully matched, but Cartons (${cartonDiff > 0 ? '+' : ''}${cartonDiff}) and CBM (${cbmDiff > 0 ? '+' : ''}${cbmDiff.toFixed(2)}) mismatched.`;
  } else {
    // All 3 metrics mismatch
    category = 'ALL_METRICS_MISMATCH';
    categoryGroup = 'Multi-Metric Mismatch';
    categoryLabel = 'Multi-Metric Discrepancy (कार्टन, CBM और वेट तीनों मिसमैच)';
    summary = `Cartons (${cartonDiff > 0 ? '+' : ''}${cartonDiff}), CBM (${cbmDiff > 0 ? '+' : ''}${cbmDiff.toFixed(2)}), and Weight (${weightDiff > 0 ? '+' : ''}${weightDiff.toFixed(1)} kg) all differ.`;
  }

  return {
    carton: {
      received: rQty,
      loaded: lQty,
      diff: cartonDiff,
      status: cartonStatus,
      isMatched: isCartonMatched,
    },
    cbm: {
      received: rCbm,
      loaded: lCbm,
      diff: cbmDiff,
      status: cbmStatus,
      isMatched: isCbmMatched,
    },
    weight: {
      received: rWeight,
      loaded: lWeight,
      diff: weightDiff,
      status: weightStatus,
      isMatched: isWeightMatched,
    },
    category,
    categoryLabel,
    categoryGroup,
    isFullyMatched,
    hasMismatch,
    hasZeroException,
    zeroExceptionDetails,
    summary,
  };
}

export interface IBalanceMetric {
  received: number;
  loaded: number;
  remaining: number;
  balance: number;
  isZero: boolean;
}

export interface IBalanceExceptionEvaluation {
  ctn: IBalanceMetric;
  cbm: IBalanceMetric;
  weight: IBalanceMetric;
  hasException: boolean;
  hasZeroException: boolean;
  hasOverloadException: boolean;
  hasShortage: boolean;
  hasExcessOverload: boolean;
  isFullyBalanced: boolean;
  category: ExceptionCategory | 'FULLY_BALANCED' | 'ALL_NON_ZERO_BALANCE' | 'FULLY_LOADED_EXCEPTION' | 'PARTLY_LOADED_EXCEPTION';
  categoryLabel: string;
  categoryGroup: string;
  summary: string;
}

const EPSILON = 0.001;
const isZero = (value: number) => Math.abs(value) < EPSILON;
const round3 = (value: number) => Number((Number(value) || 0).toFixed(3));

/** Actual received values with any zero unit are data-entry errors. */
export function checkReceivedMetrics(received: {
  ctn: number | string | undefined;
  cbm: number | string | undefined;
  weight: number | string | undefined;
}) {
  const values = {
    ctn: parseMetricNumber(received.ctn),
    cbm: parseMetricNumber(received.cbm),
    weight: parseMetricNumber(received.weight),
  };
  const zeroUnits = (Object.keys(values) as Array<keyof typeof values>).filter((unit) => isMetricZero(values[unit]));
  const names = zeroUnits.map((unit) => unit.toUpperCase()).join(', ');
  return {
    hasError: zeroUnits.length > 0,
    zeroUnits,
    label: zeroUnits.length === 3 ? 'All received units are zero' : `Received ${names} is zero`,
    detail: zeroUnits.length === 3
      ? 'Actual received CTN, CBM, and Weight are all 0. Correct the receipt before matching it to a load quantity.'
      : `Actual received ${names} is 0. Correct the receipt before matching it to a load quantity.`,
  };
}

export function evaluateReceiptException(rec: {
  received: { ctn: number; cbm: number; weight: number };
  loaded: { ctn: number; cbm: number; weight: number };
  availToLoad?: { ctn: number; cbm: number; weight: number };
}) {
  const calculatedRemaining = {
    ctn: Math.max(0, round3(rec.received.ctn - rec.loaded.ctn)),
    cbm: Math.max(0, round3(rec.received.cbm - rec.loaded.cbm)),
    weight: Math.max(0, round3(rec.received.weight - rec.loaded.weight)),
  };
  const reconciliation = reconcileInventoryItem({
    receipt: '',
    warehouse: '',
    received: rec.received,
    loaded: rec.loaded,
    availableToLoad: rec.availToLoad || calculatedRemaining,
  });
  const receivedError = checkReceivedMetrics(rec.received);
  const remainingZero = checkZeroDiscrepancy(reconciliation.availableToLoad.ctn, reconciliation.availableToLoad.cbm, reconciliation.availableToLoad.weight);
  const hasLoadedCargo = Object.values(reconciliation.loaded).some((value) => value > EPSILON);
  const hasRemainingZeroError = hasLoadedCargo && remainingZero.hasZeroException;
  if (!reconciliation.hasException && !receivedError.hasError && !hasRemainingZeroError) return null;
  const varianceZero = checkZeroDiscrepancy(reconciliation.variance.ctn, reconciliation.variance.cbm, reconciliation.variance.weight);
  const hasZeroSyncError = varianceZero.hasZeroException || hasRemainingZeroError;
  return {
    ...rec,
    availToLoad: reconciliation.availableToLoad,
    remaining: reconciliation.availableToLoad,
    diff: reconciliation.variance,
    category: receivedError.hasError ? 'INVALID_RECEIVED_METRICS' : reconciliation.exceptionType as ExceptionCategory,
    categoryLabel: receivedError.hasError ? receivedError.label : reconciliation.exceptionType,
    hasMathMismatch: true,
    hasZeroSyncError: hasZeroSyncError || receivedError.hasError,
    isZeroSyncError: hasZeroSyncError || receivedError.hasError,
    hasShortage: Object.values(reconciliation.variance).some((value) => value > EPSILON),
    hasOverload: Object.values(reconciliation.variance).some((value) => value < -EPSILON),
    paramErrors: {
      ctn: Math.abs(reconciliation.variance.ctn) > EPSILON,
      cbm: Math.abs(reconciliation.variance.cbm) > EPSILON,
      weight: Math.abs(reconciliation.variance.weight) > EPSILON,
    },
    zeroExceptionDetails: (hasZeroSyncError || receivedError.hasError) ? {
      side: 'LOADING_PLAN',
      type: varianceZero.type || 'ZERO_WEIGHT',
      label: receivedError.hasError ? receivedError.label : hasRemainingZeroError ? remainingZero.label || 'Remaining units are inconsistent' : varianceZero.label || 'Variance differs across units',
      description: receivedError.hasError ? receivedError.detail : hasRemainingZeroError ? remainingZero.detail || 'Remaining units are inconsistent.' : varianceZero.detail || 'One or more units have a non-zero reconciliation variance.',
    } : undefined,
  };
}

function legacyEvaluateReceiptException(rec: {
  received: { ctn: number; cbm: number; weight: number };
  loaded: { ctn: number; cbm: number; weight: number };
  availToLoad: { ctn: number; cbm: number; weight: number };
}) {
  const { received, loaded, availToLoad } = rec;
  const diff = {
    ctn: round3(received.ctn - loaded.ctn - availToLoad.ctn),
    cbm: round3(received.cbm - loaded.cbm - availToLoad.cbm),
    weight: round3(received.weight - loaded.weight - availToLoad.weight),
  };
  const hasMathMismatch = !isZero(diff.ctn) || !isZero(diff.cbm) || !isZero(diff.weight);
  const availZeroCount = [availToLoad.ctn, availToLoad.cbm, availToLoad.weight].filter(isZero).length;
  const hasZeroSyncError = availZeroCount > 0 && availZeroCount < 3;
  if (!hasMathMismatch && !hasZeroSyncError) return null;

  const isAvailAllZero = availZeroCount === 3;
  const hasShortage = diff.ctn > EPSILON || diff.cbm > EPSILON || diff.weight > EPSILON;
  const hasOverload = diff.ctn < -EPSILON || diff.cbm < -EPSILON || diff.weight < -EPSILON;
  return {
    ...rec,
    diff,
    category: isAvailAllZero ? 'FULLY_LOADED_EXCEPTION' as const : 'PARTLY_LOADED_EXCEPTION' as const,
    hasMathMismatch,
    hasZeroSyncError,
    hasShortage,
    hasOverload,
    paramErrors: {
      ctn: !isZero(diff.ctn) || (isZero(availToLoad.ctn) && hasZeroSyncError),
      cbm: !isZero(diff.cbm) || (isZero(availToLoad.cbm) && hasZeroSyncError),
      weight: !isZero(diff.weight) || (isZero(availToLoad.weight) && hasZeroSyncError),
    },
  };
}

export function auditReceiptRecord(record: any) {
  const evaluated = evaluateReceiptException({
    received: record.received,
    loaded: record.loaded,
    availToLoad: record.remaining,
  });
  return evaluated ? { ...record, ...evaluated, isZeroSyncError: evaluated.hasZeroSyncError } : null;
}

export function evaluateBalanceException(
  received: { ctn: number | string | undefined; cbm: number | string | undefined; weight: number | string | undefined },
  loaded: { ctn: number | string | undefined; cbm: number | string | undefined; weight: number | string | undefined },
  availableToLoad?: { ctn: number | string | undefined; cbm: number | string | undefined; weight: number | string | undefined }
): IBalanceExceptionEvaluation {
  const receivedMetrics = {
    ctn: parseMetricNumber(received.ctn), cbm: parseMetricNumber(received.cbm), weight: parseMetricNumber(received.weight),
  };
  const loadedMetrics = {
    ctn: parseMetricNumber(loaded.ctn), cbm: parseMetricNumber(loaded.cbm), weight: parseMetricNumber(loaded.weight),
  };
  const calculatedRemaining = {
    ctn: Math.max(0, round3(receivedMetrics.ctn - loadedMetrics.ctn)),
    cbm: Math.max(0, round3(receivedMetrics.cbm - loadedMetrics.cbm)),
    weight: Math.max(0, round3(receivedMetrics.weight - loadedMetrics.weight)),
  };
  const reconciliation = reconcileInventoryItem({
    receipt: '',
    warehouse: '',
    received: receivedMetrics,
    loaded: loadedMetrics,
    availableToLoad: availableToLoad || calculatedRemaining,
  });
  const receivedError = checkReceivedMetrics(receivedMetrics);
  const remaining = reconciliation.availableToLoad;
  const reconciliationDiff = reconciliation.variance;
  const hasMathMismatch = reconciliation.hasException;
  const zeroCheck = checkZeroDiscrepancy(reconciliationDiff.ctn, reconciliationDiff.cbm, reconciliationDiff.weight);
  const remainingZeroCheck = checkZeroDiscrepancy(remaining.ctn, remaining.cbm, remaining.weight);
  const hasLoadedCargo = Object.values(loadedMetrics).some((value) => value > EPSILON);
  const hasRemainingZeroException = hasLoadedCargo && remainingZeroCheck.hasZeroException;
  const hasZeroException = (hasMathMismatch && zeroCheck.hasZeroException) || receivedError.hasError || hasRemainingZeroException;
  const hasNegativeVariance = Object.values(reconciliationDiff).some((value) => value < -EPSILON);
  const hasPositiveVariance = Object.values(reconciliationDiff).some((value) => value > EPSILON);
  const metric = (key: keyof typeof remaining): IBalanceMetric => ({
    received: receivedMetrics[key],
    loaded: loadedMetrics[key],
    remaining: remaining[key],
    balance: reconciliationDiff[key],
    isZero: isMetricZero(remaining[key]),
  });
  const allRemainingZero = isMetricZero(remaining.ctn) && isMetricZero(remaining.cbm) && isMetricZero(remaining.weight);
  const hasException = hasMathMismatch || receivedError.hasError || hasRemainingZeroException;
  const category = receivedError.hasError
    ? 'INVALID_RECEIVED_METRICS'
    : hasMathMismatch ? reconciliation.exceptionType as ExceptionCategory : allRemainingZero ? 'FULLY_BALANCED' : 'ALL_NON_ZERO_BALANCE';
  const categoryLabel = hasZeroException ? (zeroCheck.label || 'Zero-unit mismatch') : hasMathMismatch ? 'Received − Loaded − Available mismatch' : allRemainingZero ? 'Fully Loaded' : 'Goods Available';
  const summary = receivedError.hasError
    ? receivedError.detail
    : hasRemainingZeroException
    ? remainingZeroCheck.detail || 'One or more remaining units are zero while another remains non-zero.'
    : hasZeroException
    ? zeroCheck.detail || 'One or more units are zero while another unit remains non-zero.'
    : hasMathMismatch ? `Received − loaded − available must be zero for every unit (CTN ${reconciliationDiff.ctn}, CBM ${reconciliationDiff.cbm}, Weight ${reconciliationDiff.weight}).`
    : allRemainingZero ? 'All remaining units are zero; item is fully loaded.' : 'All remaining units are positive; item is available for loading.';
  const displayCategoryLabel = receivedError.hasError
    ? receivedError.label
    : hasMathMismatch
    ? ({
        OVERLOADED_NEGATIVE_BALANCE: 'Over-loaded / Negative Balance',
        UNACCOUNTED_STOCK_POSITIVE_VARIANCE: 'Unaccounted Stock / Positive Variance',
        UNIT_RATIO_MISMATCH: 'Unit Ratio Mismatch',
      } as Record<string, string>)[reconciliation.exceptionType] || categoryLabel
    : categoryLabel;
  return {
    ctn: metric('ctn'), cbm: metric('cbm'), weight: metric('weight'),
    hasException,
    hasZeroException,
    hasOverloadException: hasNegativeVariance,
    hasShortage: hasPositiveVariance,
    hasExcessOverload: hasNegativeVariance,
    isFullyBalanced: !hasException,
    category,
    categoryLabel: displayCategoryLabel,
    categoryGroup: receivedError.hasError ? 'Data Entry Errors' : hasMathMismatch ? 'Inventory Reconciliation' : category,
    summary,
  };
}

function legacyEvaluateBalanceException(
  received: { ctn: number | string | undefined; cbm: number | string | undefined; weight: number | string | undefined },
  loaded: { ctn: number | string | undefined; cbm: number | string | undefined; weight: number | string | undefined },
  remaining: { ctn: number | string | undefined; cbm: number | string | undefined; weight: number | string | undefined }
): IBalanceExceptionEvaluation {
  const ctnReceived = parseMetricNumber(received.ctn);
  const cbmReceived = parseMetricNumber(received.cbm);
  const weightReceived = parseMetricNumber(received.weight);
  const ctnLoaded = parseMetricNumber(loaded.ctn);
  const cbmLoaded = parseMetricNumber(loaded.cbm);
  const weightLoaded = parseMetricNumber(loaded.weight);
  const ctnRemaining = parseMetricNumber(remaining.ctn);
  const cbmRemaining = parseMetricNumber(remaining.cbm);
  const weightRemaining = parseMetricNumber(remaining.weight);

  const auditedRecord = auditReceiptRecord({
    received: { ctn: ctnReceived, cbm: cbmReceived, weight: weightReceived },
    loaded: { ctn: ctnLoaded, cbm: cbmLoaded, weight: weightLoaded },
    remaining: { ctn: ctnRemaining, cbm: cbmRemaining, weight: weightRemaining },
  });
  const ctnDiff = auditedRecord?.diff.ctn ?? round3(ctnReceived - ctnLoaded - ctnRemaining);
  const cbmDiff = auditedRecord?.diff.cbm ?? round3(cbmReceived - cbmLoaded - cbmRemaining);
  const weightDiff = auditedRecord?.diff.weight ?? round3(weightReceived - weightLoaded - weightRemaining);

  const ctnIsZero = isZero(ctnDiff);
  const cbmIsZero = isZero(cbmDiff);
  const weightIsZero = isZero(weightDiff);
  const allZero = ctnIsZero && cbmIsZero && weightIsZero;
  const hasZeroException = auditedRecord?.isZeroSyncError || false;
  const hasOverloadException = auditedRecord?.hasOverload || false;
  const hasShortage = auditedRecord?.hasShortage || false;
  const hasExcessOverload = hasOverloadException;
  const hasException = Boolean(auditedRecord);

  const metric = (receivedValue: number, loadedValue: number, remainingValue: number, diff: number, zero: boolean): IBalanceMetric => ({
    received: receivedValue,
    loaded: loadedValue,
    remaining: remainingValue,
    balance: diff,
    isZero: zero,
  });
  const ctnMetric = metric(ctnReceived, ctnLoaded, ctnRemaining, ctnDiff, ctnIsZero);
  const cbmMetric = metric(cbmReceived, cbmLoaded, cbmRemaining, cbmDiff, cbmIsZero);
  const weightMetric = metric(weightReceived, weightLoaded, weightRemaining, weightDiff, weightIsZero);

  const category = auditedRecord?.category || (isZero(ctnRemaining) && isZero(cbmRemaining) && isZero(weightRemaining) ? 'FULLY_LOADED_EXCEPTION' : 'PARTLY_LOADED_EXCEPTION');
  const categoryLabel = hasException
    ? `${category === 'FULLY_LOADED_EXCEPTION' ? 'Fully Loaded' : 'Partly Loaded'} Discrepancy`
    : 'Balanced';
  const categoryGroup = category;
  const summary = hasException
    ? `${categoryLabel}: discrepancy CTN=${ctnDiff}, CBM=${cbmDiff}, Weight=${weightDiff}${hasShortage ? ' (Shortage)' : ''}${hasOverloadException ? ' (Excess/Overloaded)' : ''}.`
    : 'Received, loaded, and remaining values reconcile to zero discrepancy for all three metrics.';

  return {
    ctn: ctnMetric,
    cbm: cbmMetric,
    weight: weightMetric,
    hasException,
    hasZeroException,
    hasOverloadException,
    hasShortage,
    hasExcessOverload,
    isFullyBalanced: allZero,
    category,
    categoryLabel,
    categoryGroup,
    summary,
  };
}

export interface IResolvedWarehouseMetrics {
  qty: number;
  cbm: number;
  weight: number;
  qtySource: string;
  cbmSource: string;
  weightSource: string;
}

/**
 * Resolves actual received metrics only from approved corrections or raw receipt fields:
 *   1. Approved salesDiscrepancy actual values
 *   2. Top-level wh.quantity / wh.volume / wh.weight
 *   3. Sum of wh.items[] line items
 *   4. Sum of wh.goodsItems[]
 */
export function resolveWarehouseActualMetrics(wh: any): IResolvedWarehouseMetrics {
  if (!wh) {
    return {
      qty: 0,
      cbm: 0,
      weight: 0,
      qtySource: 'missing_wh_doc',
      cbmSource: 'missing_wh_doc',
      weightSource: 'missing_wh_doc',
    };
  }

  const sumArrField = (arr: any, keys: string[]): number => {
    if (!Array.isArray(arr) || arr.length === 0) return 0;
    let total = 0;
    for (const entry of arr) {
      for (const k of keys) {
        const val = parseMetricNumber(entry?.[k]);
        if (val > 0) {
          total += val;
          break;
        }
      }
    }
    return total;
  };

  // 1. Approved Discrepancy overrides
  const discApproved = wh.salesDiscrepancy?.status === 'Approved';
  const discQty = discApproved ? parseMetricNumber(wh.salesDiscrepancy?.actualCtn) : 0;
  const discCbm = discApproved ? parseMetricNumber(wh.salesDiscrepancy?.actualCbm) : 0;
  const discWt = discApproved ? parseMetricNumber(wh.salesDiscrepancy?.actualWeight) : 0;

  // 2. Top-level warehouse fields
  const topQty = parseMetricNumber(wh.quantity);
  const topCbm = parseMetricNumber(wh.volume);
  const topWt = parseMetricNumber(wh.weight);

  // 3. Receipt items[] sum (supports total or per-unit multiplication if unit field exists)
  const itemsQty = sumArrField(wh.items, ['quantity', 'ctn', 'qty']);
  const itemsCbm = sumArrField(wh.items, ['volume', 'cbm']);
  const itemsWt = sumArrField(wh.items, ['weight', 'grossWeight']);

  // 4. goodsItems[]
  const goodsQty = sumArrField(wh.goodsItems, ['ctn', 'quantity', 'qty']);
  const goodsCbm = sumArrField(wh.goodsItems, ['cbm', 'volume']);
  const goodsWt = sumArrField(wh.goodsItems, ['weight']);

  const pickVal = (candidates: Array<[number, string]>): { val: number; src: string } => {
    for (const [raw, src] of candidates) {
      if (raw > 0) return { val: raw, src };
    }
    return { val: 0, src: 'zero_in_wh' };
  };

  const qtyRes = pickVal(
    [
      [discQty, 'discrepancy_approved'],
      [topQty, 'wh_direct'],
      [itemsQty, 'wh_items'],
      [goodsQty, 'wh_goods_items'],
    ]
  );

  const cbmRes = pickVal([
    [discCbm, 'discrepancy_approved'],
    [topCbm, 'wh_direct'],
    [itemsCbm, 'wh_items'],
    [goodsCbm, 'wh_goods_items'],
  ]);

  const wtRes = pickVal([
    [discWt, 'discrepancy_approved'],
    [topWt, 'wh_direct'],
    [itemsWt, 'wh_items'],
    [goodsWt, 'wh_goods_items'],
  ]);

  return {
    qty: qtyRes.val,
    cbm: cbmRes.val,
    weight: wtRes.val,
    qtySource: qtyRes.src,
    cbmSource: cbmRes.src,
    weightSource: wtRes.src,
  };
}
