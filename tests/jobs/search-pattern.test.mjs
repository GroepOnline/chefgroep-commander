import assert from 'node:assert/strict';
import test from 'node:test';
import { assertSearchPattern } from '../../packages/jobs/src/search-pattern.js';

test('portable regex contract rejects dialect-only escapes', () => {
  for (const pattern of [
    '\\v',
    '\\p{L}',
    '[[:alpha:]]',
    '\\R',
    '(?i:needle)',
    '(?<=needle)',
    '(?<!needle)',
    '\\u{0061}',
    '\\x{61}',
  ]) {
    assert.throws(
      () => assertSearchPattern(pattern, { searchType: 'content' }),
      /unsupported regex construct|invalid search pattern/,
      `expected ${pattern} to be rejected`,
    );
  }
});

test('literal search skips regex dialect checks', () => {
  assert.doesNotThrow(() => assertSearchPattern('\\v', {
    searchType: 'content',
    literalSearch: true,
  }));
});

test('file search skips regex dialect checks for regex metacharacters', () => {
  assert.doesNotThrow(() => assertSearchPattern('(?<=needle)', { searchType: 'files' }));
});
