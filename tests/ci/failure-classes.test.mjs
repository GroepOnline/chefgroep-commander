import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  appendLedger,
  classifyRun,
  countClasses,
  issueTitle,
  planIssueActions,
  readLedger,
  recurringClasses,
  selectBackfillRuns,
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

test('classifyRun records infra aborts and timeouts, not cancelled runs', () => {
  const jobs = [
    { name: 'native', conclusion: 'failure', steps: [{ name: 'boot', conclusion: 'success' }] },
    { name: 'codeql', conclusion: 'timed_out', steps: [{ name: 'scan', conclusion: 'timed_out' }] },
    { name: 'gate', conclusion: 'cancelled', steps: [{ name: 'wait', conclusion: 'cancelled' }] },
  ];
  assert.deepEqual(
    classifyRun({ ...run, jobs }).map((e) => e.class),
    ['native/(job)', 'codeql/scan']
  );
});

test('selectBackfillRuns keeps unknown failures and drops cancels, other workflows and known ids', () => {
  const runs = [
    {
      id: 1,
      name: 'CI',
      conclusion: 'failure',
      updated_at: '2026-10-01T00:00:00Z',
      run_attempt: 1,
      head_sha: 'a',
    },
    {
      id: 2,
      name: 'CI',
      conclusion: 'cancelled',
      updated_at: '2026-10-03T00:00:00Z',
      run_attempt: 1,
      head_sha: 'b',
    },
    {
      id: 3,
      name: 'codeql',
      conclusion: 'timed_out',
      updated_at: '2026-10-04T00:00:00Z',
      run_attempt: 2,
      head_sha: 'c',
    },
    {
      id: 4,
      name: 'CI',
      conclusion: 'failure',
      updated_at: '2026-10-02T00:00:00Z',
      run_attempt: 1,
      head_sha: 'd',
    },
    {
      id: 5,
      name: 'Other',
      conclusion: 'failure',
      updated_at: '2026-10-05T00:00:00Z',
      run_attempt: 1,
      head_sha: 'e',
    },
  ];
  const selected = selectBackfillRuns(runs, [{ run_id: 1, class: 'q/s' }]);
  assert.deepEqual(
    selected.map((item) => [item.id, item.run_attempt]),
    [
      [3, 1],
      [3, 2],
      [4, 1],
    ]
  );
  assert.equal(selected[1].run_attempt, 2);
});

test('backfill covers 3+ missed runs and every missing attempt after a successful rerun', () => {
  const recent = [
    {
      id: 10,
      name: 'CI',
      status: 'completed',
      conclusion: 'success',
      run_attempt: 2,
      updated_at: '2026-10-31T20:00:00Z',
    },
    {
      id: 11,
      name: 'CI',
      status: 'completed',
      conclusion: 'failure',
      run_attempt: 2,
      updated_at: '2026-10-31T19:00:00Z',
    },
    ...[12, 13, 14].map((id) => ({
      id,
      name: 'CI',
      status: 'completed',
      conclusion: 'failure',
      run_attempt: 1,
      updated_at: '2026-10-31T18:00:00Z',
    })),
  ];
  const known = [{ run_id: 11, run_attempt: 1, class: 'quality/npm test' }];
  const selected = selectBackfillRuns(recent, known);
  assert.deepEqual(
    selected.map((r) => [r.id, r.run_attempt]),
    [
      [10, 1],
      [10, 2],
      [11, 2],
      [12, 1],
      [13, 1],
      [14, 1],
    ]
  );
  assert.throws(
    () =>
      selectBackfillRuns(
        Array.from({ length: 1000 }, (_, i) => ({
          ...recent[2],
          id: 100 + i,
        })),
        []
      ),
    /cap/i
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

test('countClasses windows follow run_at, the actual failure time', () => {
  // ts is the ledger receipt stamp; run_at is when the CI run happened. A
  // backfilled row is received late but must not stretch the window.
  const entries = [
    { class: 'a/b', run_id: 1, ts: '2026-11-01T00:00:00Z', run_at: '2026-10-30T00:00:00Z' },
    { class: 'a/b', run_id: 2, ts: '2026-11-02T00:00:00Z', run_at: '2026-10-31T00:00:00Z' },
    { class: 'a/b', run_id: 3, ts: '2026-11-03T00:00:00Z' }, // no run_at: ts fallback
  ];
  const [cls] = countClasses(entries);
  assert.equal(cls.first, '2026-10-30T00:00:00Z');
  assert.equal(cls.last, '2026-11-03T00:00:00Z');
});

test('recurringClasses never promotes the merge-gate roll-up', () => {
  // AGENTS.md: merge-gate is the roll-up, never the class — it fails whenever
  // any mandatory lane fails, so it stays out of the actionable recurring set.
  const entries = [
    { class: 'merge-gate/Require every mandatory job to succeed', run_id: 1 },
    { class: 'merge-gate/Require every mandatory job to succeed', run_id: 2 },
    { class: 'q/s', run_id: 1 },
    { class: 'q/s', run_id: 2 },
  ];
  assert.deepEqual(
    recurringClasses(entries).map((c) => c.class),
    ['q/s']
  );
  // The roll-up still appears in the per-class counts: it is recorded, just
  // not actionable.
  assert.equal(countClasses(entries)[0].class, 'merge-gate/Require every mandatory job to succeed');
});

const ledgerIssue = (number, cls, extra = {}) => ({
  number,
  title: issueTitle(cls),
  state: 'open',
  user: { login: 'github-actions[bot]' },
  labels: [],
  ...extra,
});

test('planIssueActions creates one labeled issue per class with no exact-title match', () => {
  const cls = 'Analyze (actions)/Perform CodeQL Analysis';
  const unrelated = { number: 1, title: issueTitle('other/step'), state: 'open', labels: [] };
  assert.deepEqual(planIssueActions([cls, cls, ''], [unrelated]), [
    { action: 'create', class: cls, title: issueTitle(cls) },
  ]);
});

test('planIssueActions keeps the oldest open ledger issue and closes newer duplicates', () => {
  const cls = 'Analyze (javascript-typescript)/Perform CodeQL Analysis';
  const pages = [
    [ledgerIssue(443, cls), ledgerIssue(276, cls)],
    [ledgerIssue(300, cls), { ...ledgerIssue(310, cls), pull_request: {} }],
  ];
  assert.deepEqual(planIssueActions([cls], pages), [
    { action: 'label', number: 276 },
    { action: 'close', number: 300, canonical: 276 },
    { action: 'close', number: 443, canonical: 276 },
  ]);
});

test('planIssueActions is idempotent once the canonical issue is labeled', () => {
  const cls = 'quality/Agent graph source freshness and generated files';
  const issues = [
    ledgerIssue(250, cls, { labels: [{ name: 'ci-failure-class' }] }),
    ledgerIssue(260, cls, { state: 'closed' }),
  ];
  assert.deepEqual(planIssueActions([cls], issues), []);
});

test('planIssueActions never re-files a closed class or touches issues other authors opened', () => {
  const closed = 'node-tests/Canonical Node test suite';
  const human = 'security/Dependency vulnerability gate';
  const issues = [
    ledgerIssue(251, closed, { state: 'closed' }),
    ledgerIssue(254, human, { user: { login: 'someone' } }),
    ledgerIssue(255, human, { user: { login: 'someone' } }),
  ];
  assert.deepEqual(planIssueActions([closed, human], issues), []);
});

test('planIssueActions caps duplicate closes per run across classes', () => {
  const a = 'Analyze (actions)/Archive SARIF artifact';
  const b = 'Analyze (actions)/Perform CodeQL Analysis';
  const issues = [1, 2, 3]
    .map((n) => ledgerIssue(n, a))
    .concat([4, 5, 6].map((n) => ledgerIssue(n, b)));
  const closes = planIssueActions([a, b], issues, { closeLimit: 3 }).filter(
    (x) => x.action === 'close'
  );
  assert.deepEqual(
    closes.map((x) => x.number),
    [2, 3, 5]
  );
  assert.throws(() => planIssueActions([a], { items: [] }), /must be an array/);
  assert.throws(() => planIssueActions([a], [], { closeLimit: -1 }), /closeLimit/);
});

test('planIssueActions drains a pre-dedup backlog in one run by default', () => {
  // The old 30/run default needed days to converge on the ~150 duplicates that
  // search-based dedup had filed; the default must drain a realistic backlog.
  const cls = 'Analyze (actions)/Perform CodeQL Analysis';
  const issues = Array.from({ length: 121 }, (_, index) => ledgerIssue(100 + index, cls));
  const closes = planIssueActions([cls], issues).filter((action) => action.action === 'close');
  assert.equal(closes.length, 120, 'every duplicate beyond the canonical issue closes');
  assert.equal(closes[0].canonical, 100, 'the oldest open ledger issue stays canonical');
  assert.equal(
    issues.filter((issue) => !closes.some((close) => close.number === issue.number)).length,
    1
  );
});

test('issue-plan CLI honors --close-limit so the workflow cap is the real bound', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ci-ledger-cli-'));
  try {
    const cls = 'Analyze (actions)/Archive SARIF artifact';
    const issuesFile = path.join(dir, 'issues.json');
    const recurringFile = path.join(dir, 'recurring.txt');
    writeFileSync(issuesFile, JSON.stringify([1, 2, 3].map((n) => ledgerIssue(n, cls))));
    writeFileSync(recurringFile, `${cls}\n`);
    const script = path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../scripts/ci/failure-classes.mjs'
    );
    const result = spawnSync(
      process.execPath,
      [script, 'issue-plan', issuesFile, recurringFile, '--close-limit', '1'],
      { encoding: 'utf8' }
    );
    assert.equal(result.status, 0, result.stderr);
    const actions = result.stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    assert.deepEqual(actions, [
      { action: 'label', number: 1 },
      { action: 'close', number: 2, canonical: 1 },
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
