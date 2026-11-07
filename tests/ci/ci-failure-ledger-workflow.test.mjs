import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { WATCHED_WORKFLOWS } from '../../scripts/ci/failure-classes.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const workflow = readFileSync(path.join(root, '.github/workflows/ci-failure-ledger.yml'), 'utf8');

test('failure ledger binds jobs to attempt and preserves large blobs', () => {
  assert.match(workflow, /\/attempts\/\$\{RUN_ATTEMPT\}\/jobs/);
  assert.match(workflow, /\/git\/blobs\/\$\{sha\}/);
  assert.match(workflow, /git hash-object ledger\/ledger\.jsonl/);
  assert.match(workflow, /remote_sha=.*--jq \.sha/);
  assert.doesNotMatch(workflow, /contents\/ci-failures\/ledger\.jsonl.*--jq \.content/);
});

test('recurring issues are reconciled after partial publication or retry', () => {
  assert.match(workflow, /jq -r '\.recurring\[\]' ledger\/classes\.json > recurring\.txt/);
  assert.match(workflow, /issues\?state=all&per_page=100" --paginate \\\n/);
  assert.match(workflow, /\| jq -s \. > issues\.json/);
  assert.match(workflow, /failure-classes\.mjs issue-plan issues\.json recurring\.txt/);
  assert.match(workflow, /done < issue-actions\.jsonl/);
  assert.doesNotMatch(workflow, /steps\.record\.outputs\.newly_recurring/);
});

test('tracking issues never rely on issue search and carry the ledger label', () => {
  assert.doesNotMatch(workflow, /gh issue list[^\n]*--search/);
  assert.match(workflow, /ISSUE_LABEL: ci-failure-class/);
  assert.match(workflow, /gh label create "\$ISSUE_LABEL"[^\n]*--force/);
  assert.match(workflow, /gh issue create [^\n]*--label "\$ISSUE_LABEL"/);
  assert.match(workflow, /gh issue close "\$number"/);
});

test('duplicate closes drain a backlog under an explicit cap and time budget', () => {
  // A fixed 30-per-run cap left hundreds of pre-dedup duplicates open while
  // every run reported success: the cap must be explicit and the remainder
  // must stay visible.
  assert.match(workflow, /CLOSE_LIMIT: '\d+'/);
  assert.match(workflow, /CLOSE_BUDGET_SECONDS: '\d+'/);
  assert.match(
    workflow,
    /failure-classes\.mjs issue-plan issues\.json recurring\.txt \\\n\s*--label "\$ISSUE_LABEL" --close-limit "\$CLOSE_LIMIT"/
  );
  assert.match(workflow, /deadline=\$\(\(SECONDS \+ CLOSE_BUDGET_SECONDS\)\)/);
  assert.match(workflow, /deferred=\$\(\(deferred \+ 1\)\)/);
  assert.match(workflow, /::warning::deferred \$\{deferred\} duplicate closes/);
  assert.match(workflow, /for attempt in 1 2; do/);
  assert.match(workflow, /failed=\$\(\(failed \+ 1\)\)/);
  assert.match(workflow, /failed to close \$\{failed\} duplicate issues/);
});

test('cancelled runs are not classes and pending recorders queue instead of replacing each other', () => {
  assert.match(workflow, /queue: max/);
  assert.match(workflow, /cancel-in-progress: false/);
  assert.match(workflow, /cron: '23 \* \* \* \*'/);
  assert.match(workflow, /backfill-plan/);
  assert.doesNotMatch(workflow, /\["failure","timed_out","cancelled"\]/);
  for (const name of WATCHED_WORKFLOWS) {
    assert.match(workflow, new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
});

test('workflow_run checkout stays on the trusted default branch', () => {
  assert.match(workflow, /ref: main/);
  assert.match(workflow, /zizmor: ignore\[dangerous-triggers\]/);
  assert.doesNotMatch(workflow, /ref: \$\{\{ github\.event\.workflow_run\.head_sha \}\}/);
  assert.doesNotMatch(workflow, /download-artifact/);
});

test('scheduled backfill fetches a paginated time window rather than a truncated failure top-N', () => {
  assert.match(workflow, /queue: max/);
  assert.match(workflow, /created=>=/);
  assert.match(workflow, /--paginate --slurp \| jq '\[\.\[\]\.workflow_runs\[\]\]' > runs\.json/);
  assert.doesNotMatch(workflow, /actions\/runs\?status=failure&per_page=50/);
});

test('all multiline workflow shell steps parse with bash -n', () => {
  const scripts = [];
  let current = null;
  for (const line of workflow.split('\n')) {
    if (line === '        run: |') {
      if (current !== null) scripts.push(current.join('\n'));
      current = [];
    } else if (current !== null && (line.startsWith('          ') || line === '')) {
      current.push(line.startsWith('          ') ? line.slice(10) : '');
    } else if (current !== null) {
      scripts.push(current.join('\n'));
      current = null;
    }
  }
  if (current !== null) scripts.push(current.join('\n'));
  assert.ok(scripts.length >= 3, 'expected classify, publish and issue shell steps');
  for (const [index, source] of scripts.entries()) {
    const check = spawnSync('bash', ['-n'], { input: source, encoding: 'utf8' });
    assert.equal(check.status, 0, `shell step ${index + 1}: ${check.stderr}`);
  }
});
