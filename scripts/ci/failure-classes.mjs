#!/usr/bin/env node
// CI failure ledger: classify a failed run's jobs/steps into failure classes,
// append them to a JSONL ledger, and count classes. A class is
// `<job>/<step>`; the AGENTS.md second-time rule treats the same CI job +
// failing step twice as a recurring class that requires a solution artifact
// under .compound-engineering/artifacts/solutions/ (problem_type: ci-failure)
// plus a local-preflight extension in the fixing PR.
//
// Idempotency: ledger entries dedup on (run_id, run_attempt, class) so a
// replayed workflow_run event cannot duplicate rows, while a re-run attempt
// that fails the same way still counts toward the second-time rule.
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const KNOWN_CONCLUSIONS = new Set(['failure', 'timed_out']);

// Display names of the workflows this ledger records. Kept in sync with the
// workflow_run list in ci-failure-ledger.yml; the hourly backfill uses it so
// a cancelled recorder can still catch a real regression.
export const WATCHED_WORKFLOWS = [
  'CI',
  'codeql',
  'Commander release readiness (non-publishing)',
  'Commander publication probe (read-only)',
  'Refresh Commander graph',
];

// Reconcile all attempts in the bounded lookback, including prior failures
// when a rerun ultimately succeeded. Dedup is by (run_id, attempt), never just
// run_id: two failing attempts contribute separate ledger occurrences.
// Refuse partial API windows or a truncated selection rather than losing data.
export function selectBackfillRuns(
  runs,
  ledgerEntries,
  { workflowNames = WATCHED_WORKFLOWS, limit = 1000 } = {}
) {
  if (runs.length >= 1000) throw new Error('backfill API cap reached: split time window');
  const names = new Set(workflowNames);
  const known = new Set(
    ledgerEntries.map((entry) => String(entry.run_id) + '|' + String(entry.run_attempt ?? 1))
  );
  const ranked = [...runs].sort((a, b) =>
    String(b.updated_at ?? '').localeCompare(String(a.updated_at ?? ''))
  );
  const selected = [];
  for (const run of ranked) {
    if (!names.has(run.name)) continue;
    if (run.status && run.status !== 'completed') continue;
    if (
      !Number.isSafeInteger(run.id) ||
      !Number.isSafeInteger(run.run_attempt) ||
      run.run_attempt < 1
    ) {
      throw new Error('malformed run id/attempt in backfill');
    }
    // A success/cancellation after a rerun may conceal an earlier failure.
    if (!['failure', 'timed_out'].includes(run.conclusion) && run.run_attempt === 1) continue;
    for (let attempt = 1; attempt <= run.run_attempt; attempt++) {
      if (known.has(String(run.id) + '|' + String(attempt))) continue;
      if (selected.length >= limit) throw new Error('backfill selection cap reached');
      selected.push({
        id: run.id,
        run_attempt: attempt,
        name: run.name,
        head_sha: run.head_sha ?? null,
        updated_at: run.updated_at ?? null,
      });
    }
  }
  return selected;
}

export function classKey(job, step) {
  return `${job}/${step}`;
}

function dedupKey(e) {
  return `${e.run_id}|${e.run_attempt ?? ''}|${e.class}`;
}

// jobs: REST payload for /actions/runs/{run_id}/jobs (object with .jobs or an
// array of jobs). Produces one ledger entry per actually-failed step
// (failure/timed_out) plus one `(job)` entry for a failed job whose steps
// never got a conclusion (infrastructure aborts). Cancelled jobs and steps
// are not classes: superseding cancellation is not a regression. Steps
// skipped because an earlier step failed are not failures either.
export function classifyRun({
  workflow = null,
  run_id = null,
  run_attempt = null,
  head_sha = null,
  run_at = null,
  jobs = [],
}) {
  const list = Array.isArray(jobs) ? jobs : jobs.jobs || [];
  const entries = [];
  for (const job of list) {
    const jobName = job.name ?? 'job';
    const failedSteps = (job.steps || []).filter((step) => KNOWN_CONCLUSIONS.has(step.conclusion));
    for (const step of failedSteps) {
      entries.push({
        class: classKey(jobName, step.name ?? 'step'),
        workflow,
        job: jobName,
        step: step.name ?? 'step',
        run_id,
        run_attempt,
        head_sha,
        run_at,
      });
    }
    if (KNOWN_CONCLUSIONS.has(job.conclusion) && failedSteps.length === 0) {
      entries.push({
        class: classKey(jobName, '(job)'),
        workflow,
        job: jobName,
        step: '(job)',
        run_id,
        run_attempt,
        head_sha,
        run_at,
      });
    }
  }
  return entries;
}

export function readLedger(file) {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

// Appends entries that are not already in the ledger (dedup on
// run_id+run_attempt+class). Returns {appended, duplicates} — appended rows get
// a `ts` receipt stamp.
export function appendLedger(file, entries, ts = new Date().toISOString()) {
  const existing = new Set(readLedger(file).map(dedupKey));
  const fresh = entries.filter((e) => {
    const key = dedupKey(e);
    if (existing.has(key)) return false;
    existing.add(key);
    return true;
  });
  if (!fresh.length) return { appended: 0, duplicates: entries.length };
  mkdirSync(path.dirname(file), { recursive: true });
  const lines = fresh.map((e) => JSON.stringify({ ts, ...e })).join('\n') + '\n';
  appendFileSync(file, lines);
  return { appended: fresh.length, duplicates: entries.length - fresh.length };
}

// countClasses: class -> {class, count, first, last, run_ids[]}
// first/last bound the actual failure window: run_at (when the CI run
// happened) wins over ts (when the ledger workflow received and stamped the
// entry), so backfilled rows do not stretch the window to receipt time.
export function countClasses(entries) {
  const byClass = new Map();
  for (const e of entries) {
    const stamp = e.run_at ?? e.ts ?? null;
    const cur = byClass.get(e.class) ?? {
      class: e.class,
      count: 0,
      first: stamp,
      last: stamp,
      run_ids: [],
    };
    cur.count += 1;
    if (stamp != null) {
      if (cur.first == null || stamp < cur.first) cur.first = stamp;
      if (cur.last == null || stamp > cur.last) cur.last = stamp;
    }
    if (e.run_id != null && !cur.run_ids.includes(e.run_id)) cur.run_ids.push(e.run_id);
    byClass.set(e.class, cur);
  }
  return [...byClass.values()].sort((a, b) => b.count - a.count || a.class.localeCompare(b.class));
}

// AGENTS.md "CI failure discipline": `merge-gate` is the roll-up, never the
// class — it fails whenever any mandatory lane fails, so its entries stay in
// the ledger but are never promoted to an actionable recurring class.
const ROLLUP_CLASS_PREFIX = 'merge-gate/';

// AGENTS.md second-time rule: the same CI job + failing step twice.
export function recurringClasses(entries, threshold = 2) {
  return countClasses(entries).filter(
    (c) => c.count >= threshold && !c.class.startsWith(ROLLUP_CLASS_PREFIX)
  );
}

export function writeSummary(file, entries) {
  const classes = countClasses(entries);
  const recurring = recurringClasses(entries);
  writeFileSync(
    file,
    JSON.stringify(
      {
        generated_at: new Date().toISOString(),
        totals: { entries: entries.length, classes: classes.length, recurring: recurring.length },
        classes,
        recurring: recurring.map((c) => c.class),
      },
      null,
      2
    ) + '\n'
  );
}

export const ISSUE_TITLE_PREFIX = 'Recurring CI failure class: ';
export const ISSUE_LABEL = 'ci-failure-class';
export const ISSUE_AUTHOR = 'github-actions[bot]';
// A pre-REST-dedup backlog is collapsed over several runs when this cap is too
// low: each run closes at most closeLimit duplicates, so 30/run left ~150 open
// duplicates for days while every hourly run reported success. The workflow
// budgets wall-clock time separately; this number only bounds API writes.
export const DEFAULT_CLOSE_LIMIT = 200;

export function issueTitle(cls) {
  return ISSUE_TITLE_PREFIX + cls;
}

function hasLabel(issue, label) {
  return (issue.labels || []).some((l) => l.name === label);
}

// issues: the complete REST issue list (one array, or the array of pages that
// `gh api --paginate --slurp` emits). Never use issue search here: the search
// index lags new issues and reads the parentheses in job names as syntax, so a
// search-based check missed existing issues and filed one per reconcile.
// Result: one open issue per class. Create it when no issue has the exact
// title, label the oldest open issue the ledger filed, and close newer open
// ledger duplicates (at most closeLimit per run, to stay under GitHub's
// secondary rate limit). A closed issue still suppresses a new one.
export function planIssueActions(
  recurring,
  issues,
  { label = ISSUE_LABEL, author = ISSUE_AUTHOR, closeLimit = DEFAULT_CLOSE_LIMIT } = {}
) {
  if (!Number.isInteger(closeLimit) || closeLimit < 0)
    throw new Error('closeLimit must be a non-negative integer');
  if (!Array.isArray(issues)) throw new Error('issue list must be an array');
  const list = issues.flat().filter((issue) => issue && !issue.pull_request);
  const actions = [];
  let closes = 0;
  for (const cls of new Set(recurring.filter(Boolean))) {
    const title = issueTitle(cls);
    const matches = list.filter((issue) => issue.title === title);
    if (matches.length === 0) {
      actions.push({ action: 'create', class: cls, title });
      continue;
    }
    const open = matches
      .filter((issue) => issue.state === 'open' && issue.user?.login === author)
      .sort((a, b) => a.number - b.number);
    if (open.length === 0) continue;
    const [canonical, ...duplicates] = open;
    if (!hasLabel(canonical, label)) actions.push({ action: 'label', number: canonical.number });
    for (const duplicate of duplicates) {
      if (closes >= closeLimit) break;
      closes += 1;
      actions.push({ action: 'close', number: duplicate.number, canonical: canonical.number });
    }
  }
  return actions;
}

function opt(argv, name) {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : null;
}

export function main(argv = process.argv.slice(2)) {
  const cmd = argv[0];
  const file = argv[1];
  const threshold = opt(argv, '--threshold') == null ? 2 : Number(opt(argv, '--threshold'));

  if (cmd === 'classify') {
    // classify <jobs.json> --workflow W --run-id N --run-attempt A --sha S --run-at T > entries.jsonl
    const jobs = JSON.parse(readFileSync(file, 'utf8'));
    const entries = classifyRun({
      workflow: opt(argv, '--workflow'),
      run_id: opt(argv, '--run-id') == null ? null : Number(opt(argv, '--run-id')),
      run_attempt: opt(argv, '--run-attempt') == null ? null : Number(opt(argv, '--run-attempt')),
      head_sha: opt(argv, '--sha'),
      run_at: opt(argv, '--run-at'),
      jobs,
    });
    process.stdout.write(
      entries.map((e) => JSON.stringify(e)).join('\n') + (entries.length ? '\n' : '')
    );
    return 0;
  }

  if (cmd === 'backfill-plan') {
    // backfill-plan <runs.json> <ledger.jsonl> — JSON array of runs still missing.
    const runs = JSON.parse(readFileSync(file, 'utf8'));
    const selected = selectBackfillRuns(Array.isArray(runs) ? runs : [], readLedger(argv[2]));
    process.stdout.write(JSON.stringify(selected));
    return 0;
  }

  if (cmd === 'issue-plan') {
    // issue-plan <issues.json> <recurring.txt> [--label L] [--close-limit N] — JSONL issue actions.
    const issues = JSON.parse(readFileSync(file, 'utf8'));
    const recurring = readFileSync(argv[2], 'utf8')
      .split('\n')
      .map((line) => line.trim());
    const closeLimitArg = opt(argv, '--close-limit');
    const actions = planIssueActions(recurring, issues, {
      label: opt(argv, '--label') ?? ISSUE_LABEL,
      ...(closeLimitArg == null ? {} : { closeLimit: Number(closeLimitArg) }),
    });
    process.stdout.write(
      actions.map((a) => JSON.stringify(a)).join('\n') + (actions.length ? '\n' : '')
    );
    return 0;
  }

  if (cmd === 'append') {
    // append <ledger.jsonl> <entries.jsonl> — dedup-merge into the ledger and
    // print the report (recurring classes are computed against the merged file).
    const ledgerFile = file;
    const entries = readFileSync(argv[2], 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line));
    const before = new Set(recurringClasses(readLedger(ledgerFile), threshold).map((c) => c.class));
    const { appended, duplicates } = appendLedger(ledgerFile, entries);
    const after = recurringClasses(readLedger(ledgerFile), threshold);
    const report = {
      appended,
      duplicates,
      recurring: after.map((c) => c.class),
      newly_recurring: after.filter((c) => !before.has(c.class)).map((c) => c.class),
    };
    console.log(JSON.stringify(report));
    console.error(
      `failure-classes: appended ${appended} entries to ${ledgerFile} (${duplicates} duplicates skipped)`
    );
    return 0;
  }

  if (cmd === 'count') {
    const entries = readLedger(file);
    console.log(JSON.stringify(countClasses(entries), null, 2));
    return 0;
  }
  if (cmd === 'summary') {
    const entries = readLedger(file);
    writeSummary(argv[2], entries);
    const recurring = recurringClasses(entries);
    console.error(
      `failure-classes: ${entries.length} entries, ${recurring.length} recurring classes`
    );
    return recurring.length > 0 ? 2 : 0;
  }
  console.error(
    'usage: failure-classes.mjs classify <jobs.json> [opts] | backfill-plan <runs.json> <ledger.jsonl> | issue-plan <issues.json> <recurring.txt> [--label L] [--close-limit N] | append <ledger.jsonl> <entries.jsonl> | count <ledger.jsonl> | summary <ledger.jsonl> <out.json>'
  );
  return 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main());
}
