import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const WORKFLOWS_DIR = path.join(ROOT, '.github/workflows');
const ci = fs.readFileSync(path.join(WORKFLOWS_DIR, 'ci.yml'), 'utf8');
const codeql = fs.readFileSync(path.join(WORKFLOWS_DIR, 'codeql.yml'), 'utf8');
const script = fs.readFileSync(path.join(ROOT, 'scripts/ci/dispatch-oci-fallback.sh'), 'utf8');
const readme = fs.readFileSync(path.join(ROOT, 'deploy/ci-runners/README.md'), 'utf8');

const DYNAMIC_GROUP_EXPR =
  "${{ github.event.inputs.runner_group || vars.COMMANDER_CI_RUNNER_GROUP || 'commander-ci-ephemeral' }}";
const DYNAMIC_LABELS_EXPR =
  "${{ (github.event.inputs.runner_group || vars.COMMANDER_CI_RUNNER_GROUP) == 'chefgroep-ci-ephemeral' && 'chefgroep-ci-oci' || 'commander-ci-oci' }}";
const WORKFLOW_CALL_DYNAMIC_GROUP_EXPR =
  "${{ inputs.runner_group || vars.COMMANDER_CI_RUNNER_GROUP || 'commander-ci-ephemeral' }}";
const WORKFLOW_CALL_DYNAMIC_LABELS_EXPR =
  "${{ (inputs.runner_group || vars.COMMANDER_CI_RUNNER_GROUP) == 'chefgroep-ci-ephemeral' && 'chefgroep-ci-oci' || 'commander-ci-oci' }}";

// Explicit allowlist of jobs that MUST remain pinned to commander-ci-ephemeral / commander-ci-oci.
const PINNED_EPHEMERAL_ALLOWLIST = new Map([
  [
    'oci-arc-admission-smoke.yml:admission-smoke',
    'Probes commander-ci-ephemeral specifically and asserts commander-ci-oci-* runner identity',
  ],
  [
    'release-artifact.yml:build',
    'Requires pinned Rust 1.98.0, Zig 0.16.0, and cargo-zigbuild 0.23.4 toolchain on the Commander pool',
  ],
]);

const PINNED_PUBLISHER_JOBS = [
  'release-artifact.yml:stage',
  'release-artifact.yml:attest',
  'release-artifact.yml:publish',
  'release-publisher-smoke.yml:admission',
];

const MIGRATED_WORKFLOWS = [
  'ci.yml',
  'codeql.yml',
  'release.yml',
  'graph-refresh.yml',
  'release-publication-probe.yml',
  'ci-failure-ledger.yml',
  'labels.yml',
  'release-artifact.yml',
];

function referencesCommanderPool(runsOn) {
  if (!runsOn) return false;
  const serialized = typeof runsOn === 'string' ? runsOn : JSON.stringify(runsOn);
  return /\bcommander-ci-(?:ephemeral|oci)\b/.test(serialized);
}

function hasRunnerGroupDispatchInput(doc) {
  const input = doc?.on?.workflow_dispatch?.inputs?.runner_group;
  if (!input || input.type !== 'choice' || input.default !== 'commander-ci-ephemeral') {
    return false;
  }
  const options = Array.isArray(input.options) ? input.options : [];
  return options.includes('commander-ci-ephemeral') && options.includes('chefgroep-ci-ephemeral');
}

function findRunnerFallbackViolations(workflowDocs, allowlist = PINNED_EPHEMERAL_ALLOWLIST) {
  const violations = [];
  for (const [file, doc] of workflowDocs) {
    const jobs = doc?.jobs && typeof doc.jobs === 'object' ? Object.entries(doc.jobs) : [];
    let usesDynamicPool = false;
    for (const [jobId, job] of jobs) {
      const key = `${file}:${jobId}`;
      const runsOn = job?.['runs-on'];
      if (!referencesCommanderPool(runsOn)) continue;

      if (allowlist.has(key)) {
        if (runsOn?.group !== 'commander-ci-ephemeral' || runsOn?.labels !== 'commander-ci-oci') {
          violations.push(
            `${key}: allowlisted pinned job must keep group: commander-ci-ephemeral and labels: commander-ci-oci`
          );
        }
        continue;
      }

      const hasWorkflowCallRunnerGroup = Boolean(doc?.on?.workflow_call?.inputs?.runner_group);
      const validDynamicSelector = hasWorkflowCallRunnerGroup
        ? runsOn?.group === WORKFLOW_CALL_DYNAMIC_GROUP_EXPR &&
          runsOn?.labels === WORKFLOW_CALL_DYNAMIC_LABELS_EXPR
        : (runsOn?.group === DYNAMIC_GROUP_EXPR && runsOn?.labels === DYNAMIC_LABELS_EXPR) ||
          (runsOn?.group === WORKFLOW_CALL_DYNAMIC_GROUP_EXPR &&
            runsOn?.labels === WORKFLOW_CALL_DYNAMIC_LABELS_EXPR);

      if (!validDynamicSelector) {
        violations.push(
          `${key}: hardcoded commander-ci-ephemeral/commander-ci-oci is forbidden; use vars.COMMANDER_CI_RUNNER_GROUP dynamic selector or add an explicit allowlist entry`
        );
        continue;
      }
      usesDynamicPool = true;
    }

    if (usesDynamicPool && !hasRunnerGroupDispatchInput(doc)) {
      violations.push(
        `${file}: workflow using vars.COMMANDER_CI_RUNNER_GROUP must expose on.workflow_dispatch.inputs.runner_group choice input`
      );
    }
  }
  return violations;
}

function loadAllWorkflowDocs() {
  const files = fs
    .readdirSync(WORKFLOWS_DIR)
    .filter((file) => file.endsWith('.yml') || file.endsWith('.yaml'))
    .sort();
  return files.map((file) => [file, parse(fs.readFileSync(path.join(WORKFLOWS_DIR, file), 'utf8'))]);
}

test('CI and CodeQL expose an explicit shared OCI fallback selected by variable or dispatch', () => {
  for (const [name, source] of [
    ['ci.yml', ci],
    ['codeql.yml', codeql],
  ]) {
    assert.match(source, /^  workflow_dispatch:\n    inputs:\n      runner_group:/m, name);
    assert.match(source, /^        default: commander-ci-ephemeral\s*$/m, name);
    assert.match(source, /^          - chefgroep-ci-ephemeral\s*$/m, name);

    const runsOn = (source.match(/^    runs-on:\s*$/gm) || []).length;
    const selectors = (
      source.match(
        /^      group: \$\{\{ github\.event\.inputs\.runner_group \|\| vars\.COMMANDER_CI_RUNNER_GROUP \|\| 'commander-ci-ephemeral' \}\}$/gm
      ) || []
    ).length;
    assert.equal(selectors, runsOn, `${name}: every job must use the fallback-aware selector`);
    assert.match(source, /vars\.COMMANDER_CI_RUNNER_GROUP/, name);
    assert.match(
      source,
      /^      labels: \$\{\{ \(github\.event\.inputs\.runner_group \|\| vars\.COMMANDER_CI_RUNNER_GROUP\) == 'chefgroep-ci-ephemeral' && 'chefgroep-ci-oci' \|\| 'commander-ci-oci' \}\}$/m,
      name
    );
    assert.doesNotMatch(source, /\b(ubuntu|windows|macos)-(latest|\d)/, name);
  }
});

test('fallback dispatch uses the admitted shared OCI group for both required workflows', () => {
  assert.match(script, /workflows=\(ci\.yml codeql\.yml\)/);
  assert.match(script, /gh workflow run "\$workflow"/);
  assert.match(script, /runner_group="chefgroep-ci-ephemeral"/);
  assert.doesNotMatch(script, /\bsudo\s+/);
  assert.match(readme, /chefgroep-ci-ephemeral/);
  assert.match(readme, /chefgroep-ci-oci/);
  assert.match(readme, /scripts\/ci\/dispatch-oci-fallback\.sh/);
});

test('fallback dispatch pins one resolved commit and refuses split-head evidence', () => {
  assert.match(
    script,
    /gh api "repos\/\$\{repo\}\/commits\/\$\{ref\}"/,
    'branch ref is resolved to an immutable SHA before any dispatch'
  );
  assert.match(script, /workflow_dispatch/, 'each workflow is preflighted for the trigger');
  assert.match(script, /ref=\$\{sha\}/, 'preflight reads the workflow at the pinned commit');
  assert.match(script, /headSha/, 'dispatched runs are verified against the resolved SHA');
  assert.match(script, /row\.headSha === want/, 'only a run pinned to this dispatch verifies');
  assert.match(script, /became visible at %s/, 'an invisible or foreign-only dispatch fails closed');
});

test('fallback CI and CodeQL runs on one ref never cancel each other across event types', () => {
  assert.match(ci, /group: ci-\$\{\{ github\.workflow \}\}-\$\{\{ github\.ref \}\}-\$\{\{ github\.event_name \}\}/);
  assert.match(codeql, /group: codeql-\$\{\{ github\.workflow \}\}-\$\{\{ github\.event\.pull_request\.number \|\| github\.ref \}\}-\$\{\{ github\.event_name \}\}/);
});

test('all .github/workflows/*.yml jobs targeting the ephemeral OCI pool use vars.COMMANDER_CI_RUNNER_GROUP unless allowlisted', () => {
  const workflowDocs = loadAllWorkflowDocs();
  assert.ok(workflowDocs.length > 0, 'expected workflow files under .github/workflows');

  const violations = findRunnerFallbackViolations(workflowDocs);
  assert.deepEqual(violations, []);

  const docMap = new Map(workflowDocs);
  for (const key of PINNED_EPHEMERAL_ALLOWLIST.keys()) {
    const [file, jobId] = key.split(':');
    assert.ok(docMap.get(file)?.jobs?.[jobId], `stale allowlist entry: ${key}`);
  }

  for (const key of PINNED_PUBLISHER_JOBS) {
    const [file, jobId] = key.split(':');
    const runsOn = docMap.get(file)?.jobs?.[jobId]?.['runs-on'];
    assert.equal(
      runsOn?.group,
      'commander-release-publisher',
      `${key} must remain pinned to commander-release-publisher`
    );
  }

  for (const file of MIGRATED_WORKFLOWS) {
    const source = fs.readFileSync(path.join(WORKFLOWS_DIR, file), 'utf8');
    assert.doesNotMatch(source, /\b(ubuntu|windows|macos)-(latest|\d)/, file);
    assert.ok(hasRunnerGroupDispatchInput(docMap.get(file)), `${file} must expose runner_group`);
  }

  assert.match(readme, /oci-arc-admission-smoke\.yml/);
  assert.match(readme, /release-artifact\.yml/);
  assert.match(readme, /ci-failure-ledger\.yml/);
  assert.match(readme, /graph-refresh\.yml/);
  assert.match(readme, /release-publication-probe\.yml/);
  assert.match(readme, /labels\.yml/);
});

test('hardcoded commander-ci-ephemeral job fails runner-fallback contract unless explicitly allowlisted', () => {
  const fixture = parse(`
name: Hardcoded fixture
on:
  workflow_dispatch:
jobs:
  stalled:
    runs-on:
      group: commander-ci-ephemeral
      labels: commander-ci-oci
    steps:
      - run: echo ok
`);
  const violations = findRunnerFallbackViolations([['fixture-hardcoded.yml', fixture]]);
  assert.equal(violations.length, 1);
  assert.match(violations[0], /fixture-hardcoded\.yml:stalled/);
  assert.match(violations[0], /vars\.COMMANDER_CI_RUNNER_GROUP/);

  const allowlisted = new Map([['fixture-hardcoded.yml:stalled', 'intentional test fixture']]);
  assert.deepEqual(
    findRunnerFallbackViolations([['fixture-hardcoded.yml', fixture]], allowlisted),
    []
  );
});
