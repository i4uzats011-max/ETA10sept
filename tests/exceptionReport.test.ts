import assert from 'node:assert/strict';
import test from 'node:test';
import {
  checkZeroDiscrepancy,
  checkReceivedMetrics,
  evaluateBalanceException,
  evaluateReceiptException,
  ZERO_TOLERANCE,
} from '../lib/exceptionReport.ts';

const received = { ctn: 100, cbm: 10, weight: 500 };

function evaluate(loaded: typeof received) {
  return evaluateBalanceException(received, loaded, undefined);
}

test('all eight zero combinations use one tolerance and classify correctly', () => {
  const cases = [
    { name: 'all zero', values: [0, 0, 0], exception: false },
    { name: 'all positive', values: [100, 10, 500], exception: false },
    { name: 'only CTN zero', values: [0, 10, 500], exception: true },
    { name: 'only CBM zero', values: [100, 0, 500], exception: true },
    { name: 'only Weight zero', values: [100, 10, 0], exception: true },
    { name: 'CTN and CBM zero', values: [0, 0, 500], exception: true },
    { name: 'CTN and Weight zero', values: [0, 10, 0], exception: true },
    { name: 'CBM and Weight zero', values: [100, 0, 0], exception: true },
  ];

  for (const item of cases) {
    const result = checkZeroDiscrepancy(item.values[0], item.values[1], item.values[2]);
    assert.equal(result.hasZeroException, item.exception, item.name);
  }
});

test('no loading, partial loading, and full loading are normal', () => {
  assert.equal(evaluate({ ctn: 0, cbm: 0, weight: 0 }).hasException, false);
  assert.equal(evaluate({ ctn: 40, cbm: 4, weight: 200 }).hasException, false);
  assert.equal(evaluate(received).hasException, false);
});

test('multiple container loads are evaluated after aggregation', () => {
  const loadedFromContainers = [
    { ctn: 40, cbm: 4, weight: 200 },
    { ctn: 60, cbm: 6, weight: 300 },
  ];
  const loaded = loadedFromContainers.reduce(
    (total, item) => ({
      ctn: total.ctn + item.ctn,
      cbm: total.cbm + item.cbm,
      weight: total.weight + item.weight,
    }),
    { ctn: 0, cbm: 0, weight: 0 },
  );
  assert.equal(evaluate(loaded).hasException, false);
});

test('warehouse receipt and remaining balance are checked independently', () => {
  const invalidReceipt = evaluateBalanceException(
    { ctn: 100, cbm: 0, weight: 500 },
    { ctn: 0, cbm: 0, weight: 0 },
    undefined,
  );
  assert.equal(invalidReceipt.hasException, true);
  assert.equal(invalidReceipt.hasZeroException, true);

  const invalidRemaining = evaluate({ ctn: 100, cbm: 8, weight: 400 });
  assert.equal(invalidRemaining.ctn.remaining, 0);
  assert.equal(invalidRemaining.hasException, true);
  assert.match(invalidRemaining.summary, /CTN.*zero/i);
});

test('decimal values within the configured tolerance are zero', () => {
  assert.equal(ZERO_TOLERANCE, 0.001);
  assert.equal(checkZeroDiscrepancy(0.0005, 0, 0).hasZeroException, false);
  assert.equal(checkZeroDiscrepancy(0.0005, 2, 100).hasZeroException, true);
});

test('evaluateReceiptException returns only true zero-unit exceptions', () => {
  assert.equal(evaluateReceiptException({ received, loaded: { ctn: 0, cbm: 0, weight: 0 } }), null);
  const exception = evaluateReceiptException({
    received,
    loaded: { ctn: 100, cbm: 8, weight: 400 },
  });
  assert.ok(exception);
  assert.equal(exception.hasZeroSyncError, true);
  assert.equal(exception.remaining.ctn, 0);
});

test('received zero units are data-entry errors and stay separate from party matching', () => {
  const error = checkReceivedMetrics({ ctn: 0, cbm: 0, weight: 0 });
  assert.equal(error.hasError, true);
  assert.deepEqual(error.zeroUnits, ['ctn', 'cbm', 'weight']);

  const evaluation = evaluateBalanceException(
    { ctn: 0, cbm: 0, weight: 0 },
    { ctn: 0, cbm: 0, weight: 0 },
    { ctn: 0, cbm: 0, weight: 0 },
  );
  assert.equal(evaluation.hasException, true);
  assert.equal(evaluation.category, 'INVALID_RECEIVED_METRICS');
  assert.match(evaluation.summary, /Correct the receipt/i);
});
