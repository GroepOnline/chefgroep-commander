import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  appendLedger,
  classifyRun,
  countClasses,
  readLedger,
  recurringClasses,
} from '../../scripts/ci/failure-classes.mjs';

const run = {
  workflow: 'CI',
  run_id: 100,
  run_attempt: 1,
  head_sha: 'abc',
  run_at: '2026-10-29T00:00:00Z',
};

test('classifyRun emits one entry per actually-failed step', () => {
  const jobs = [
    {
      name: 'quality',
      conclusion: 'failure',
      steps: [
        { name: 'checkout', conclusion: 'success' },
        { name: 'agent-graph --check', conclusion: 'failure' },
      ],
    },
  ];
  assert.deepEqual(
    classifyRun({ ...run, jobs }).map((e) => e.class),
    ['quality/agent-graph --check']
  );
});

test('classifyRun never classifies steps skipped after an earlier failure', () => {
  const jobs = [
    {
      name: 'node-tests',
      conclusion: 'failure',
      steps: [
        { name: 'npm test', conclusion: 'failure', status: 'completed' },
        { name: 'upload evidence', conclusion: 'skipped', status: 'completed' },
        { name: 'post cleanup', conclusion: 'skipped', status: 'completed' },
      ],
    },
  ];
  assert.deepEqual(
    classifyRun({ ...run, jobs }).map((e) => e.class),
    ['node-tests/npm test']
  );
});

test('classifyRun falls back to a (job) entry for infra aborts, timeouts and cancels', () => {
  const jobs = [
    { name: 'native', conclusion: 'failure', steps: [{ name: 'boot', conclusion: 'success' }] },
    { name: 'codeql', conclusion: 'timed_out', steps: [{ name: 'scan', conclusion: 'timed_out' }] },
    { name: 'gate', conclusion: 'cancelled', steps: [{ name: 'wait', conclusion: 'cancelled' }] },
  ];
  assert.deepEqual(
    classifyRun({ ...run, jobs }).map((e) => e.class),
    ['native/(job)', 'codeql/scan', 'gate/wait']
  );
});

function withLedger(fn) {
  const dir = mkdtempSync(path.join(tmpdir(), 'ci-ledger-'));
  try {
    return fn(path.join(dir, 'ledger.jsonl'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('appendLedger dedups replayed events on run_id+run_attempt+class', () => {
  withLedger((file) => {
    const entries = classifyRun({
      ...run,
      jobs: [{ name: 'q', conclusion: 'failure', steps: [{ name: 's', conclusion: 'failure' }] }],
    });
    assert.deepEqual(appendLedger(file, entries, 't1'), { appended: 1, duplicates: 0 });
    // Same event reprocessed (workflow_run replay / publish retry): no rows added.
    assert.deepEqual(appendLedger(file, entries, 't2'), { appended: 0, duplicates: 1 });
    assert.equal(readLedger(file).length, 1);
    // A rerun attempt failing the same class is a NEW occurrence and counts.
    const attempt2 = classifyRun({
      ...run,
      run_attempt: 2,
      jobs: [{ name: 'q', conclusion: 'failure', steps: [{ name: 's', conclusion: 'failure' }] }],
    });
    assert.deepEqual(appendLedger(file, attempt2, 't3'), { appended: 1, duplicates: 0 });
    assert.equal(readLedger(file).length, 2);
    assert.equal(recurringClasses(readLedger(file))[0].class, 'q/s');
  });
});

test('countClasses aggregates per class and recurringClasses applies the second-time rule', () => {
  const entries = [
    { class: 'a/b', run_id: 1, ts: 't1' },
    { class: 'a/b', run_id: 2, ts: 't2' },
    { class: 'a/c', run_id: 1, ts: 't1' },
  ];
  const counts = countClasses(entries);
  assert.equal(counts[0].class, 'a/b');
  assert.equal(counts[0].count, 2);
  assert.deepEqual(counts[0].run_ids, [1, 2]);
  assert.deepEqual(
    recurringClasses(entries).map((c) => c.class),
    ['a/b']
  );
  assert.deepEqual(recurringClasses(entries, 3), []);
});
