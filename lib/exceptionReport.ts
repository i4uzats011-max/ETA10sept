import { parseMetricNumber } from './metricUtils';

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
  | 'OVERLOADED';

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
export function checkZeroDiscrepancy(ctn: number, cbm: number, weight: number): IZeroDiscrepancyCheck {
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
  isFullyBalanced: boolean;
  category: ExceptionCategory | 'FULLY_BALANCED' | 'ALL_NON_ZERO_BALANCE';
  categoryLabel: string;
  categoryGroup: string;
  summary: string;
}

export function evaluateBalanceException(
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

  const ctnDiff = ctnReceived - ctnLoaded - ctnRemaining;
  const cbmDiff = cbmReceived - cbmLoaded - cbmRemaining;
  const weightDiff = weightReceived - weightLoaded - weightRemaining;
  const isZero = (value: number) => Math.abs(value) < 0.001;
  const isNegative = (value: number) => value < -0.001;

  const ctnIsZero = isZero(ctnDiff);
  const cbmIsZero = isZero(cbmDiff);
  const weightIsZero = isZero(weightDiff);
  const allZero = ctnIsZero && cbmIsZero && weightIsZero;
  const anyZero = ctnIsZero || cbmIsZero || weightIsZero;
  const hasZeroException = anyZero && !allZero;
  const hasOverloadException = isNegative(ctnDiff) || isNegative(cbmDiff) || isNegative(weightDiff);
  const hasException = hasOverloadException || hasZeroException;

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

  const category = hasOverloadException
    ? 'OVERLOADED'
    : hasZeroException
    ? 'ZERO_METRIC_EXCEPTION'
    : allZero
    ? 'FULLY_BALANCED'
    : 'ALL_NON_ZERO_BALANCE';
  const categoryLabel = hasOverloadException
    ? 'Overloaded'
    : hasZeroException
    ? 'Zero Mismatch'
    : allZero
    ? 'Balanced (0, 0, 0)'
    : 'Pending Balance (All Non-Zero)';
  const categoryGroup = hasOverloadException
    ? 'Overloaded'
    : hasZeroException
    ? 'Zero Mismatch'
    : allZero
    ? 'Matched'
    : 'Balanced Partial';
  const summary = hasOverloadException
    ? `Overloaded: discrepancy CTN=${ctnDiff}, CBM=${cbmDiff}, Weight=${weightDiff}.`
    : hasZeroException
    ? `Zero Mismatch: discrepancy CTN=${ctnDiff}, CBM=${cbmDiff}, Weight=${weightDiff}.`
    : allZero
    ? 'Received, loaded, and remaining values reconcile to zero discrepancy for all three metrics.'
    : `Non-zero discrepancy across all metrics: CTN=${ctnDiff}, CBM=${cbmDiff}, Weight=${weightDiff}.`;

  return {
    ctn: ctnMetric,
    cbm: cbmMetric,
    weight: weightMetric,
    hasException,
    hasZeroException,
    hasOverloadException,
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
 * Resolves the true actual Warehouse metrics (CTN, CBM, Weight) by checking every valid
 * warehouse storage field in priority order instead of prematurely defaulting to 0:
 *   1. Approved salesDiscrepancy actual values
 *   2. Top-level wh.quantity / wh.volume / wh.weight
 *   3. Sum of wh.items[] line items
 *   4. loadedQuantity + remainingQuantity (and loadedVolume+remainingVolume, loadedWeight+remainingWeight)
 *   5. Sum of wh.loadedItems[] + wh.balanceItem
 *   6. Sum of wh.goodsItems[]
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
  const discQty = discApproved ? Math.round(parseMetricNumber(wh.salesDiscrepancy?.actualCtn)) : 0;
  const discCbm = discApproved ? parseMetricNumber(wh.salesDiscrepancy?.actualCbm) : 0;
  const discWt = discApproved ? parseMetricNumber(wh.salesDiscrepancy?.actualWeight) : 0;

  // 2. Top-level warehouse fields
  const topQty = Math.round(parseMetricNumber(wh.quantity));
  const topCbm = parseMetricNumber(wh.volume);
  const topWt = parseMetricNumber(wh.weight);

  // 3. Receipt items[] sum (supports total or per-unit multiplication if unit field exists)
  const itemsQty = Math.round(sumArrField(wh.items, ['quantity', 'ctn', 'qty']));
  const itemsCbm = sumArrField(wh.items, ['volume', 'cbm']);
  const itemsWt = sumArrField(wh.items, ['weight', 'grossWeight']);

  // 4. Cumulative loaded + remaining stored on WarehouseReceipt
  const loadedPlusRemQty = Math.round(
    Math.max(0, parseMetricNumber(wh.loadedQuantity)) + Math.max(0, parseMetricNumber(wh.remainingQuantity))
  );
  const loadedPlusRemCbm =
    Math.max(0, parseMetricNumber(wh.loadedVolume)) + Math.max(0, parseMetricNumber(wh.remainingVolume));
  const loadedPlusRemWt =
    Math.max(0, parseMetricNumber(wh.loadedWeight)) + Math.max(0, parseMetricNumber(wh.remainingWeight));

  // 5. loadedItems[] + balanceItem
  const loadedItemsQty = Math.round(
    sumArrField(wh.loadedItems, ['ctn', 'quantity', 'qty']) + Math.max(0, parseMetricNumber(wh.balanceItem?.ctn ?? wh.balanceItem?.quantity))
  );
  const loadedItemsCbm =
    sumArrField(wh.loadedItems, ['cbm', 'volume']) + Math.max(0, parseMetricNumber(wh.balanceItem?.cbm ?? wh.balanceItem?.volume));
  const loadedItemsWt =
    sumArrField(wh.loadedItems, ['weight']) + Math.max(0, parseMetricNumber(wh.balanceItem?.weight));

  // 6. goodsItems[]
  const goodsQty = Math.round(sumArrField(wh.goodsItems, ['ctn', 'quantity', 'qty']));
  const goodsCbm = sumArrField(wh.goodsItems, ['cbm', 'volume']);
  const goodsWt = sumArrField(wh.goodsItems, ['weight']);

  const pickVal = (candidates: Array<[number, string]>, isInt = false): { val: number; src: string } => {
    for (const [raw, src] of candidates) {
      const n = isInt ? Math.round(raw) : Number(raw.toFixed(3));
      if (n > 0) return { val: n, src };
    }
    return { val: 0, src: 'zero_in_wh' };
  };

  const qtyRes = pickVal(
    [
      [discQty, 'discrepancy_approved'],
      [topQty, 'wh_direct'],
      [itemsQty, 'wh_items'],
      [loadedPlusRemQty, 'wh_loaded_plus_remaining'],
      [loadedItemsQty, 'wh_loaded_items'],
      [goodsQty, 'wh_goods_items'],
    ],
    true
  );

  const cbmRes = pickVal([
    [discCbm, 'discrepancy_approved'],
    [topCbm, 'wh_direct'],
    [itemsCbm, 'wh_items'],
    [loadedPlusRemCbm, 'wh_loaded_plus_remaining'],
    [loadedItemsCbm, 'wh_loaded_items'],
    [goodsCbm, 'wh_goods_items'],
  ]);

  const wtRes = pickVal([
    [discWt, 'discrepancy_approved'],
    [topWt, 'wh_direct'],
    [itemsWt, 'wh_items'],
    [loadedPlusRemWt, 'wh_loaded_plus_remaining'],
    [loadedItemsWt, 'wh_loaded_items'],
    [goodsWt, 'wh_goods_items'],
  ]);

  return {
    qty: qtyRes.val,
    cbm: cbmRes.val,
    weight: Number(wtRes.val.toFixed(2)),
    qtySource: qtyRes.src,
    cbmSource: cbmRes.src,
    weightSource: wtRes.src,
  };
}
