import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeMaxResults } from '../../packages/jobs/src/search-limits.js';

test('search maxResults normalization is a positive safe integer', () => {
  assert.equal(normalizeMaxResults(undefined), 500);
  assert.equal(normalizeMaxResults(0), 1);
  assert.equal(normalizeMaxResults(-4.9), 1);
  assert.equal(normalizeMaxResults(4.9), 4);
  assert.equal(normalizeMaxResults(Number.MAX_VALUE), Number.MAX_SAFE_INTEGER - 1);
});

test('non-finite search maxResults fails closed', () => {
  assert.throws(() => normalizeMaxResults(Number.NaN), /maxResults must be finite/);
  assert.throws(() => normalizeMaxResults(Number.POSITIVE_INFINITY), /maxResults must be finite/);
});
