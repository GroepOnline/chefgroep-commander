import assert from 'node:assert/strict';
import test from 'node:test';
import {
  changedFiles,
  focusedTests,
  jqRequired,
  jqSatisfies,
  nodeSatisfies,
  parseJqVersion,
} from '../../scripts/prepush.mjs';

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
    [
      'packages/gateway/src/x.mjs',
      'scripts/ci/y.mjs',
      'tests/jobs/x.test.mjs',
      'crates/z.rs',
      'tests/../evil.test.mjs',
    ],
    exists,
    list
  );
  assert.deepEqual(out, [
    'tests/ci/b.test.mjs',
    'tests/gateway/a.test.mjs',
    'tests/jobs/x.test.mjs',
  ]);
});

test("focusedTests maps the gate's own tooling and fails closed on unknown scripts", () => {
  const dirs = { 'tests/ci': ['b.test.mjs'] };
  const exists = (p) => p in dirs;
  const list = (d) => dirs[d];
  assert.deepEqual(focusedTests(['scripts/prepush.mjs'], exists, list), ['tests/ci/b.test.mjs']);
  assert.deepEqual(focusedTests(['scripts/local-verify.mjs', '.husky/pre-push'], exists, list), [
    'tests/ci/b.test.mjs',
  ]);
  assert.equal(focusedTests(['scripts/generate-agent-graph.mjs'], exists, list), null);
  assert.equal(focusedTests(['scripts/other/new.mjs'], exists, list), null);
});

test('nodeSatisfies requires Node >=22.22.1, not just major 22', () => {
  assert.equal(nodeSatisfies('22.0.0'), false);
  assert.equal(nodeSatisfies('22.22.0'), false);
  assert.equal(nodeSatisfies('22.22.1'), true);
  assert.equal(nodeSatisfies('22.23.0'), true);
  assert.equal(nodeSatisfies('23.0.0'), true);
  assert.equal(nodeSatisfies('21.9.9'), false);
});

test('changedFiles returns null when no main ref resolves', () => {
  const fails = () => ({ status: 1, stdout: '' });
  assert.equal(changedFiles(fails), null);
  const ok = (args) =>
    args[0] === 'merge-base' ? { status: 0, stdout: 'abc123\n' } : { status: 0, stdout: 'a.mjs\n' };
  assert.deepEqual(changedFiles(ok), ['a.mjs']);
});

test('jq is required for --all, a widened scope, or a tests/ci selection', () => {
  assert.equal(jqRequired(true, []), true);
  assert.equal(jqRequired(false, null), true);
  assert.equal(jqRequired(false, ['tests/ci/x.test.mjs']), true);
  assert.equal(jqRequired(false, ['tests/deploy/x.test.mjs']), false);
  assert.equal(jqRequired(false, []), false);
});
