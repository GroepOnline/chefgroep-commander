import assert from 'node:assert/strict';
import test from 'node:test';
import { series, summarize } from '../../scripts/bench-commanderd.mjs';

test('summarize reports median and range', () => {
  assert.deepEqual(summarize([4, 1, 3]), { n: 3, median: 3, min: 1, max: 4 });
  assert.deepEqual(summarize([1, 100]), { n: 2, median: 50.5, min: 1, max: 100 });
});

test('summarize refuses an empty run', () => {
  assert.throws(() => summarize([]), /no samples/);
});

test('an empty series is recorded and does not throw', () => {
  const errors = [];
  assert.equal(series([], 'idle', errors), null);
  assert.deepEqual(errors, ['idle: no samples']);
});
