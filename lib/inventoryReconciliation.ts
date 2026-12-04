import { parseMetricNumber } from './metricUtils.ts';

export type InventoryUnitValues = { ctn?: number | string; cbm?: number | string; weight?: number | string };

export interface InventoryContainerLoad extends InventoryUnitValues {
  container: string;
  containerNumber?: string;
  loadingDate?: string;
}

export interface InventoryReconciliationInput {
  receipt: string;
  itemName?: string;
  sku?: string;
  warehouse: string;
  received: InventoryUnitValues;
  loaded: InventoryUnitValues;
  availableToLoad: InventoryUnitValues;
  containers?: InventoryContainerLoad[];
}

const TOLERANCE = 0.001;
const round3 = (value: number) => Number(value.toFixed(3));

/** Reconcile the independent warehouse, container-load, and available balances. */
export function reconcileInventoryItem(input: InventoryReconciliationInput) {
  const units = ['ctn', 'cbm', 'weight'] as const;
  const received = Object.fromEntries(units.map((unit) => [unit, parseMetricNumber(input.received[unit])])) as Record<(typeof units)[number], number>;
  const loaded = Object.fromEntries(units.map((unit) => [unit, parseMetricNumber(input.loaded[unit])])) as Record<(typeof units)[number], number>;
  const availableToLoad = Object.fromEntries(units.map((unit) => [unit, parseMetricNumber(input.availableToLoad[unit])])) as Record<(typeof units)[number], number>;
  const variance = Object.fromEntries(units.map((unit) => [unit, round3(received[unit] - loaded[unit] - availableToLoad[unit])])) as Record<(typeof units)[number], number>;

  const hasException = units.some((unit) => Math.abs(variance[unit]) > TOLERANCE);
  const hasNegativeVariance = units.some((unit) => variance[unit] < -TOLERANCE);
  const hasPositiveVariance = units.some((unit) => variance[unit] > TOLERANCE);
  const hasZeroAndNonZeroVariance = units.some((unit) => Math.abs(variance[unit]) <= TOLERANCE) && hasException;
  const exceptionType = !hasException
    ? 'NONE'
    : hasZeroAndNonZeroVariance
      ? 'UNIT_RATIO_MISMATCH'
      : hasNegativeVariance
      ? 'OVERLOADED_NEGATIVE_BALANCE'
      : hasPositiveVariance
        ? 'UNACCOUNTED_STOCK_POSITIVE_VARIANCE'
        : 'UNIT_RATIO_MISMATCH';

  const containerTotals = new Map<string, {
    container: string;
    containerNumber: string;
    loadingDate: string;
    ctn: number;
    qty: number;
    cbm: number;
    weight: number;
  }>();
  for (const load of input.containers || []) {
    const name = String(load.container || 'UNASSIGNED').trim() || 'UNASSIGNED';
    const key = name.toUpperCase();
    const row = containerTotals.get(key) || {
      container: name,
      containerNumber: String(load.containerNumber || ''),
      loadingDate: String(load.loadingDate || ''),
      ctn: 0,
      qty: 0,
      cbm: 0,
      weight: 0,
    };
    row.ctn = round3(row.ctn + parseMetricNumber(load.ctn));
    row.qty = row.ctn;
    row.cbm = round3(row.cbm + parseMetricNumber(load.cbm));
    row.weight = round3(row.weight + parseMetricNumber(load.weight));
    if (!row.containerNumber && load.containerNumber) row.containerNumber = String(load.containerNumber);
    if (!row.loadingDate && load.loadingDate) row.loadingDate = String(load.loadingDate);
    containerTotals.set(key, row);
  }

  return {
    receipt: input.receipt,
    itemName: input.itemName || '',
    sku: input.sku || '',
    warehouse: input.warehouse,
    received,
    loaded,
    availableToLoad,
    variance,
    hasException,
    exceptionType,
    containerBreakdown: Array.from(containerTotals.values()),
  };
}
