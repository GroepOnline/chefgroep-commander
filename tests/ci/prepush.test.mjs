import assert from 'node:assert/strict';
import test from 'node:test';
import { focusedTests, jqSatisfies, parseJqVersion } from '../../scripts/prepush.mjs';

test('parseJqVersion reads jq --version output', () => {
  assert.deepEqual(parseJqVersion('jq-1.6\n'), { major: 1, minor: 6 });
  assert.deepEqual(parseJqVersion('jq-1.7.1'), { major: 1, minor: 7 });
  assert.equal(parseJqVersion('not jq'), null);
});

test('jqSatisfies requires jq >= 1.7', () => {
  assert.equal(jqSatisfies({ major: 1, minor: 6 }), false);
  assert.equal(jqSatisfies({ major: 1, minor: 7 }), true);
  assert.equal(jqSatisfies({ major: 2, minor: 0 }), true);
  assert.equal(jqSatisfies(null), false);
});

test('focusedTests maps changed paths to test files without inventing any', () => {
  const dirs = { 'tests/gateway': ['a.test.mjs', 'notes.md'], 'tests/ci': ['b.test.mjs'] };
  const exists = (p) => p in dirs || p === 'tests/jobs/x.test.mjs';
  const list = (d) => dirs[d];
  const out = focusedTests(
    ['packages/gateway/src/x.mjs', 'scripts/ci/y.mjs', 'tests/jobs/x.test.mjs', 'crates/z.rs', 'tests/../evil.test.mjs'],
    exists,
    list
  );
  assert.deepEqual(out, ['tests/ci/b.test.mjs', 'tests/gateway/a.test.mjs', 'tests/jobs/x.test.mjs']);
});
