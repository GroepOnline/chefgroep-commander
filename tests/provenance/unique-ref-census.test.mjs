import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  FOUNDATION_LEFTOVER_REFS,
  HOLD_WITHOUT_PR_REFS,
  M5_PACKAGE_JSON_UNION,
  MERGED_PR_LEFTOVER_REFS,
  assertM5Union,
  assertUniqueSurfaces,
  classifyUniqueRefs,
  isCursorPluginRemote,
  isOperationalRef,
  listOriginRefs,
  naiveUniqueness,
} from '../../scripts/classify-unique-refs.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SCRIPT = path.join(ROOT, 'scripts/classify-unique-refs.mjs');
const FOUNDATION = path.join(ROOT, 'docs/FOUNDATION.md');

function git(dir, args) {
  const result = spawnSync('git', ['-C', dir, ...args], {
    encoding: 'utf8',
    env: gitEnv(),
  });
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')}\n${result.stderr}${result.stdout}`);
  }
  return result.stdout.trim();
}

function gitEnv() {
  return {
    ...process.env,
    GIT_AUTHOR_NAME: 'census',
    GIT_AUTHOR_EMAIL: 'census@test',
    GIT_COMMITTER_NAME: 'census',
    GIT_COMMITTER_EMAIL: 'census@test',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    HUSKY: '0',
  };
}

function cloneLocal(src, dest) {
  const result = spawnSync('git', ['clone', '-q', '--local', src, dest], {
    encoding: 'utf8',
    env: gitEnv(),
  });
  if (result.status !== 0) {
    throw new Error(`git clone --local\n${result.stderr}${result.stdout}`);
  }
}

function writeFile(dir, rel, body) {
  const abs = path.join(dir, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, body);
}

function commitAll(dir, message) {
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', message]);
}

function byRef(rows) {
  return new Map(rows.map((row) => [row.ref, row]));
}

/**
 * Squash-leftover geometry:
 * - commit0 has coordinator v1
 * - leftover branches add runtime.js then seven empty commits (eight ahead)
 * - main independently receives the same runtime.js plus later rollback lines
 * Three-dot leftover patches stay non-empty; two-dot adds nothing main lacks.
 */
function buildCensusRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-census-'));
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'census@test']);
  git(dir, ['config', 'user.name', 'census']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  git(dir, ['config', 'core.hooksPath', '/dev/null']);

  writeFile(
    dir,
    'packages/execution/src/coordinator.js',
    'export function run() { return { ok: true }; }\n'
  );
  writeFile(dir, 'README', 'census fixture\n');
  writeFile(
    dir,
    '.cursor/settings.json',
    '{\n  "plugins": { "compound-engineering": { "enabled": false } }\n}\n'
  );
  commitAll(dir, 'commit0 coordinator v1');

  git(dir, ['branch', 'feat/async-execution-runtime']);
  git(dir, ['branch', 'feat/oauth-introspection']);
  git(dir, ['branch', 'feat/chatgpt-app']);
  git(dir, ['branch', 'feat/foundation-reconciliation']);
  git(dir, ['branch', 'recovery/20260911/execution-workspace-adapter-74bf5a88']);
  git(dir, ['branch', 'fix/strip-later-coordinator']); // stays on coordinator v1 so two-dot would strip later main lines

  git(dir, ['checkout', '-q', 'feat/async-execution-runtime']);
  writeFile(dir, 'packages/execution/src/runtime.js', 'export const runtime = "v1";\n');
  commitAll(dir, 'runtime work');
  for (let i = 2; i <= 8; i += 1) {
    git(dir, ['commit', '--allow-empty', '-q', '-m', `ahead ${i}`]);
  }

  git(dir, ['checkout', '-q', 'feat/oauth-introspection']);
  writeFile(dir, 'packages/gateway/src/oauth.mjs', 'export const oauth = true;\n');
  commitAll(dir, 'oauth');

  git(dir, ['checkout', '-q', 'feat/chatgpt-app']);
  writeFile(dir, 'packages/gateway/src/app-surface.mjs', 'export const app = true;\n');
  commitAll(dir, 'chatgpt app');

  git(dir, ['checkout', '-q', 'feat/foundation-reconciliation']);
  writeFile(dir, 'docs/FOUNDATION.md', '# foundation landed\n');
  commitAll(dir, 'foundation');

  git(dir, ['checkout', '-q', 'recovery/20260911/execution-workspace-adapter-74bf5a88']);
  writeFile(
    dir,
    'packages/execution-workspace/src/index.js',
    'export function apply() { return { expected_hash: null }; }\n'
  );
  commitAll(dir, 'recovery overlay that looks applicable');

  git(dir, ['checkout', '-q', 'main']);
  writeFile(dir, 'packages/execution/src/runtime.js', 'export const runtime = "v1";\n');
  writeFile(
    dir,
    'packages/execution/src/coordinator.js',
    'export function run() { return { rollbackReceipt: true, expected_hash: "abc" }; }\n'
  );
  writeFile(dir, 'packages/gateway/src/oauth.mjs', 'export const oauth = true;\n');
  writeFile(dir, 'packages/gateway/src/app-surface.mjs', 'export const app = true;\n');
  writeFile(dir, 'docs/FOUNDATION.md', '# foundation landed\n');
  writeFile(
    dir,
    'packages/gateway/src/forward-auth-adapter.mjs',
    'export function wrap(router) { return router; }\n'
  );
  writeFile(dir, 'docs/stale-base.md', 'line1\nline2\nline3\nline4\nline5\nline6\nline7\nline8\n');
  commitAll(dir, 'squash leftover behavior plus later coordinator');

  git(dir, ['checkout', '-q', '-b', 'cursor/che-222-screenshot-hop-auth-b40f']);
  writeFile(
    dir,
    'docs/adr/ADR-0016-authenticate-screenshot-hops-before-remote-forward.md',
    '# ADR-0016\n\nAuthenticate screenshot hops before remote forward.\n'
  );
  writeFile(
    dir,
    'packages/gateway/src/forward-auth-adapter.mjs',
    `export function wrap(router) {
  if (!identity()) {
    throw new Error('SCREEN_CAPTURE_AUTH_REQUIRED');
  }
  return router;
}
`
  );
  commitAll(dir, 'hop auth fail-closed');

  git(dir, ['checkout', '-q', 'main']);
  git(dir, ['checkout', '-q', '-b', 'cursor/che-165-native-snapshot-b40f']);
  writeFile(dir, 'crates/commanderd/src/snapshot.rs', 'pub fn store() {}\n');
  commitAll(dir, 'native snapshots');

  git(dir, ['checkout', '-q', 'main']);
  git(dir, ['checkout', '-q', '-b', 'cursor/che-191-workload-identity-b40f']);
  writeFile(dir, 'packages/policy/src/workload.js', 'export const workload = true;\n');
  commitAll(dir, 'workload identity');

  git(dir, ['checkout', '-q', 'main']);
  git(dir, ['checkout', '-q', '-b', 'cursor/che-192-placement-lease-b40f']);
  writeFile(dir, 'packages/targets/src/placement.js', 'export const placement = true;\n');
  commitAll(dir, 'placement lease');

  git(dir, ['checkout', '-q', 'main']);
  git(dir, ['checkout', '-q', '-b', 'cursor/che-193-evidence-refs-b40f']);
  writeFile(dir, 'packages/evidence/src/index.js', 'export const evidence = true;\n');
  commitAll(dir, 'evidence refs');

  git(dir, ['checkout', '-q', 'main']);
  git(dir, ['checkout', '-q', '-b', 'fix/daytona-computer-use-readiness']);
  writeFile(dir, 'packages/targets/src/daytona.js', 'export function ready() { return true; }\n');
  commitAll(dir, 'daytona computer use');

  git(dir, ['checkout', '-q', 'main']);
  git(dir, ['checkout', '-q', '-b', 'cursor/plugin-settings-8400']);
  writeFile(
    dir,
    '.cursor/settings.json',
    '{\n  "plugins": { "compound-engineering": { "enabled": true } }\n}\n'
  );
  commitAll(dir, 'enable CE plugin');

  git(dir, ['checkout', '-q', 'main']);
  git(dir, ['checkout', '-q', '-b', 'stale/behind-rewrite']);
  writeFile(dir, 'docs/stale-base.md', 'unique-old\nshort\n');
  commitAll(dir, 'stale rewrite that is not net-additive');

  git(dir, ['checkout', '-q', 'main']);
  git(dir, ['checkout', '-q', '-b', 'fix/delete-stale-doc']);
  fs.rmSync(path.join(dir, 'docs/stale-base.md'));
  commitAll(dir, 'delete stale documentation');

  git(dir, ['checkout', '-q', 'main']);
  git(dir, ['checkout', '-q', '-b', 'stale/graph-only-rewrite']);
  writeFile(dir, 'docs/graph/agent-graph.json', '{"stale": true}\n');
  commitAll(dir, 'stale generated graph json');
  writeFile(dir, 'wiki/Agent-Graph.md', '# stale regenerated graph\n');
  writeFile(dir, 'packages/execution/src/runtime.js', 'export const runtime = "v2 rewrite";\n');
  commitAll(dir, 'stale graph wiki plus a rewrite');
  writeFile(dir, 'packages/execution/src/runtime.js', 'export const runtime = "v1";\n');
  commitAll(dir, 'revert rewrite; remaining diff is generated output only');

  git(dir, ['checkout', '-q', 'main']);
  git(dir, ['branch', 'stale/no-unique-diff']);

  git(dir, ['checkout', '-q', '-b', 'cursor/plugin-land-8400']);
  writeFile(dir, 'docs/plugin-land.md', 'net additive plugin remote\n');
  writeFile(
    dir,
    '.cursor/settings.json',
    '{\n  "plugins": { "compound-engineering": { "enabled": true } }\n}\n'
  );
  commitAll(dir, '8400 remote with additive docs and settings');

  git(dir, ['checkout', '-q', 'main']);
  git(dir, ['checkout', '-q', '-b', 'feat/rename-only']);
  git(dir, ['mv', 'README', 'README-renamed']);
  commitAll(dir, 'pure rename');

  git(dir, ['checkout', '-q', 'main']);
  git(dir, ['checkout', '-q', '-b', 'feat/rename-additive']);
  git(dir, ['mv', 'README', 'README-renamed']);
  fs.appendFileSync(path.join(dir, 'README-renamed'), 'new behavior\n');
  commitAll(dir, 'rename plus additive behavior');

  git(dir, ['checkout', '-q', '--orphan', 'ci-failure-ledger']);
  writeFile(dir, 'ledger/failures.json', '{"runs":["retained-operational-evidence"]}\n');
  commitAll(dir, 'independent workflow data');

  git(dir, ['checkout', '-q', 'main']);
  return dir;
}

const FIXTURE_REFS = [
  'feat/async-execution-runtime',
  'feat/oauth-introspection',
  'feat/chatgpt-app',
  'feat/foundation-reconciliation',
  'recovery/20260911/execution-workspace-adapter-74bf5a88',
  'fix/strip-later-coordinator',
  'cursor/che-222-screenshot-hop-auth-b40f',
  'cursor/che-165-native-snapshot-b40f',
  'cursor/che-191-workload-identity-b40f',
  'cursor/che-192-placement-lease-b40f',
  'cursor/che-193-evidence-refs-b40f',
  'fix/daytona-computer-use-readiness',
  'cursor/plugin-settings-8400',
  'stale/behind-rewrite',
  'fix/delete-stale-doc',
  'stale/graph-only-rewrite',
  'stale/no-unique-diff',
  'cursor/plugin-land-8400',
  'ci-failure-ledger',
];

const FIXTURE_PRS = {
  'cursor/che-222-screenshot-hop-auth-b40f': [90],
  'cursor/che-165-native-snapshot-b40f': [94],
  'cursor/che-191-workload-identity-b40f': [93],
  'cursor/che-192-placement-lease-b40f': [92],
  'cursor/che-193-evidence-refs-b40f': [91],
  'feat/oauth-introspection': [88],
  'feat/chatgpt-app': [83],
  'feat/foundation-reconciliation': [81],
};

function classifyFixture(dir, extra = {}) {
  return classifyUniqueRefs({
    repoDir: dir,
    baseRef: 'main',
    refs: FIXTURE_REFS,
    pullRequests: FIXTURE_PRS,
    ...extra,
  });
}

let fixtureDir;
let fixtureResult;
let leftoverAhead;
let recoveryNaive;

test.before(() => {
  fixtureDir = buildCensusRepo();
  fixtureResult = classifyFixture(fixtureDir);
  leftoverAhead = Number(
    git(fixtureDir, ['rev-list', '--count', 'main..feat/async-execution-runtime'])
  );
  recoveryNaive = naiveUniqueness({
    repoDir: fixtureDir,
    baseRef: 'main',
    ref: 'recovery/20260911/execution-workspace-adapter-74bf5a88',
  });
});

test.after(() => {
  fs.rmSync(fixtureDir, { recursive: true, force: true });
});

test('feat/async-execution-runtime is class B at eight ahead because FOUNDATION assigns #65', () => {
  const row = byRef(fixtureResult.refs).get('feat/async-execution-runtime');
  assert.equal(leftoverAhead, 8, 'fixture must be eight ahead so ahead-count looks unique');
  assert.equal(row.stats.threeDotEmpty, false, 'three-dot leftover patch must remain non-empty');
  assert.equal(leftoverAhead > 0, true);
  assert.equal(row.class, 'B');
  assert.equal(row.disposition, 'leftover');
  assert.match(row.reason, /foundation|#65|landed/i);
  assert.equal(row.pruneEligible, true);
  assert.equal(row.landCandidate, false);
});

test('a multi-commit branch whose only remaining diff is generated graph output is class B', () => {
  const row = byRef(fixtureResult.refs).get('stale/graph-only-rewrite');
  const ahead = Number(git(fixtureDir, ['rev-list', '--count', 'main..stale/graph-only-rewrite']));
  assert.ok(ahead >= 3, 'fixture stays ahead so commit count alone would look unique');
  assert.equal(row.class, 'B');
  assert.equal(row.disposition, 'leftover');
  assert.equal(row.landCandidate, false);
  assert.match(row.reason, /regenerated graph output|regenerate from main/i);
});

test('oauth #88, ChatGPT #83, and foundation #81 are class B despite non-empty three-dot stats', () => {
  const rows = byRef(fixtureResult.refs);
  for (const [ref, pr] of [
    ['feat/oauth-introspection', 88],
    ['feat/chatgpt-app', 83],
    ['feat/foundation-reconciliation', 81],
  ]) {
    const row = rows.get(ref);
    assert.equal(row.stats.threeDotEmpty, false, `${ref} three-dot must be non-empty leftover`);
    assert.equal(row.class, 'B', ref);
    assert.equal(row.disposition, 'leftover', ref);
    assert.deepEqual(row.prs, [pr], ref);
    assert.equal(row.pruneEligible, true, ref);
  }
});

test('fixture heads for #90 and #94 are class A and carry those PR numbers', () => {
  const rows = byRef(fixtureResult.refs);
  const hop = rows.get('cursor/che-222-screenshot-hop-auth-b40f');
  const snap = rows.get('cursor/che-165-native-snapshot-b40f');
  assert.equal(hop.class, 'A');
  assert.equal(hop.disposition, 'unique');
  assert.deepEqual(hop.prs, [90]);
  assert.equal(hop.landCandidate, true);
  assert.equal(snap.class, 'A');
  assert.equal(snap.disposition, 'unique');
  assert.deepEqual(snap.prs, [94]);
  assert.equal(snap.pruneEligible, false);
});

test('rename-aware numstat keeps pure renames non-additive and counts edits on the renamed path', () => {
  const dir = fixtureDir;
  const pureRename = naiveUniqueness({ repoDir: dir, baseRef: 'main', ref: 'feat/rename-only' });
  const additiveRename = naiveUniqueness({
    repoDir: dir,
    baseRef: 'main',
    ref: 'feat/rename-additive',
  });
  assert.equal(pureRename.twoDotAddsBehavior, false);
  assert.equal(additiveRename.twoDotAddsBehavior, true);
});

test('census fixtures list #90-#94 once each and reject a second surface for the same head', () => {
  const result = fixtureResult;
  assertUniqueSurfaces(result.refs);
  const prs = result.refs.flatMap((row) => row.prs);
  for (const n of [90, 91, 92, 93, 94]) {
    assert.equal(prs.filter((pr) => pr === n).length, 1, `PR #${n} must appear once`);
  }
  assert.throws(
    () =>
      assertUniqueSurfaces([
        ...result.refs,
        {
          ref: 'cursor/che-222-screenshot-hop-auth-b40f-dup',
          class: 'A',
          prs: [90],
        },
      ]),
    /duplicate|second|surface/i
  );
});

test('recovery/20260911/execution-workspace-adapter-74bf5a88 is class C even if hunks look applicable', () => {
  assert.equal(recoveryNaive.twoDotAddsBehavior, true, 'recovery hunks must look additive');
  const row = byRef(fixtureResult.refs).get(
    'recovery/20260911/execution-workspace-adapter-74bf5a88'
  );
  assert.equal(row.class, 'C');
  assert.equal(row.stats, null);
  assert.equal(row.disposition, 'preserve');
  assert.equal(row.pruneEligible, false);
  assert.match(row.reason, /recovery/i);
});

test('CI ledger is preserved before diffing even when it has no product merge base', () => {
  const mergeBase = spawnSync('git', ['-C', fixtureDir, 'merge-base', 'main', 'ci-failure-ledger']);
  assert.equal(mergeBase.status, 1, 'fixture must have independent operational history');
  for (const ref of [
    'ci-failure-ledger',
    'origin/ci-failure-ledger',
    'refs/heads/ci-failure-ledger',
    'refs/remotes/origin/ci-failure-ledger',
  ]) {
    const [row] = classifyFixture(fixtureDir, { refs: [ref] }).refs;
    assert.equal(isOperationalRef(ref), true);
    assert.equal(row.class, 'C');
    assert.equal(row.disposition, 'preserve');
    assert.equal(row.pruneEligible, false);
    assert.equal(row.landCandidate, false);
    assert.equal(row.stats, null);
    assert.match(row.reason, /operational data.*CI/);
  }
  assert.equal(isOperationalRef('fix/ci-failure-ledger'), false);
});

test('fix/daytona-computer-use-readiness is class A hold-without-PR, not a missing-PR defect', () => {
  const row = byRef(fixtureResult.refs).get('fix/daytona-computer-use-readiness');
  assert.equal(row.class, 'A');
  assert.equal(row.disposition, 'hold-without-pr');
  assert.deepEqual(row.prs, []);
  assert.equal(row.pruneEligible, false);
  assert.equal(row.landCandidate, false);
  assert.equal(row.missingPr, false);
});

test('M5 fixtures stay class A parked and the union check rejects a single-head lint string', () => {
  const rows = byRef(fixtureResult.refs);
  assert.equal(rows.get('cursor/che-191-workload-identity-b40f').disposition, 'parked');
  assert.equal(rows.get('cursor/che-192-placement-lease-b40f').disposition, 'parked');
  assert.equal(rows.get('cursor/che-193-evidence-refs-b40f').disposition, 'parked');
  for (const ref of [
    'cursor/che-191-workload-identity-b40f',
    'cursor/che-192-placement-lease-b40f',
    'cursor/che-193-evidence-refs-b40f',
  ]) {
    assert.equal(rows.get(ref).class, 'A');
    assert.equal(rows.get(ref).pruneEligible, false);
    assert.equal(rows.get(ref).landCandidate, false);
  }
  assertM5Union(M5_PACKAGE_JSON_UNION);
  assert.throws(
    () =>
      assertM5Union({
        lintFragments: ['packages/policy/src/workload.js'],
        testGlobs: [],
        scripts: [],
      }),
    /union|fragment/i
  );
});

test('two-dot that would delete main-owned lines is not class A', () => {
  const row = byRef(fixtureResult.refs).get('fix/strip-later-coordinator');
  assert.equal(row.class, 'B');
  assert.match(row.reason, /delete|strip|main-owned/i);
  assert.equal(row.landCandidate, false);
});

test('plugin-settings remote is not a class A land candidate and is not auto-pruned', () => {
  const row = byRef(fixtureResult.refs).get('cursor/plugin-settings-8400');
  assert.equal(row.landCandidate, false);
  assert.equal(row.pruneEligible, false);
  assert.equal(row.class, 'B');
  assert.match(row.reason, /settings/i);
  assert.equal(isCursorPluginRemote('cursor/plugin-settings-8400'), true);
});

test('shorter rewrite stays class B but is ineligible for destructive pruning', () => {
  const row = byRef(fixtureResult.refs).get('stale/behind-rewrite');
  assert.equal(row.class, 'B');
  assert.equal(row.landCandidate, false);
  assert.equal(row.pruneEligible, false);
  assert.match(row.reason, /net-additive|delete|main-owned/i);
});

test('deletion-only unique change stays class B but is ineligible for destructive pruning', () => {
  const row = byRef(fixtureResult.refs).get('fix/delete-stale-doc');
  assert.equal(row.class, 'B');
  assert.equal(row.landCandidate, false);
  assert.equal(row.pruneEligible, false);
  assert.match(row.reason, /delete|main-owned/i);
});

test('empty unique diff remains eligible for destructive pruning', () => {
  const row = byRef(fixtureResult.refs).get('stale/no-unique-diff');
  assert.equal(row.class, 'B');
  assert.equal(row.landCandidate, false);
  assert.equal(row.pruneEligible, true);
});

test('cursor/*-8400 remotes are never land candidates even with additive docs', () => {
  const row = byRef(fixtureResult.refs).get('cursor/plugin-land-8400');
  assert.equal(row.landCandidate, false);
  assert.equal(isCursorPluginRemote(row.ref), true);
});

test('classifier given an empty base name fails closed instead of comparing against HEAD', () => {
  assert.throws(
    () =>
      classifyUniqueRefs({
        repoDir: fixtureDir,
        baseRef: '',
        refs: ['feat/async-execution-runtime'],
      }),
    /base|fail closed|empty/i
  );
  const cli = spawnSync(process.execPath, [SCRIPT, `--repo=${fixtureDir}`, '--base=', '--json'], {
    encoding: 'utf8',
  });
  assert.notEqual(cli.status, 0);
  assert.match(`${cli.stderr}${cli.stdout}`, /base|fail closed|empty/i);
});

test('FOUNDATION still states that ahead-count is not uniqueness and names the classifier', () => {
  const text = fs.readFileSync(FOUNDATION, 'utf8');
  assert.match(text, /ahead count is not evidence of missing behavior/i);
  assert.match(text, /scripts\/classify-unique-refs\.mjs/);
  assert.match(text, /unique-diff/);
});

test('FOUNDATION records the M5 package.json lint and test union', () => {
  const text = fs.readFileSync(FOUNDATION, 'utf8');
  for (const fragment of M5_PACKAGE_JSON_UNION.lintFragments) {
    assert.match(text, new RegExp(fragment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
  for (const glob of M5_PACKAGE_JSON_UNION.testGlobs) {
    assert.match(text, new RegExp(glob.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
  for (const script of M5_PACKAGE_JSON_UNION.scripts) {
    assert.match(text, new RegExp(script.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
});

test('default leftover catalogs name the FOUNDATION and merged-PR refs used in fixtures', () => {
  assert.ok(FOUNDATION_LEFTOVER_REFS.includes('feat/async-execution-runtime'));
  assert.deepEqual(
    MERGED_PR_LEFTOVER_REFS.map((row) => row.pr).sort((a, b) => a - b),
    [81, 83, 88]
  );
  assert.ok(HOLD_WITHOUT_PR_REFS.includes('fix/daytona-computer-use-readiness'));
});

test('WORKSPACE forbids nested worktrees and names Cloud sequential checkout', () => {
  const text = fs.readFileSync(path.join(ROOT, 'docs/WORKSPACE.md'), 'utf8');
  // Assert the placement invariants, not one sentence's wording: the isolation
  // path and the nesting prohibition were rephrased in the 2026-10-14 layout
  // update, and a wording-locked regex failed CI on a documentation-only change.
  assert.match(text, /\.\.\/(?:\.)?worktrees\/chefgroep-commander\//);
  assert.match(
    text,
    /Do not nest (?:`\.worktrees\/`|linked worktrees) inside the\s+product checkout/
  );
  assert.match(text, /sequential checkout of one pull-request head on the agent VM/);
  assert.match(text, /STACK-READY/);
  assert.doesNotMatch(text, /vendor a `pstack\/` tree and treat Origin `gh stack` as required/);
  assert.match(text, /does not vendor a `pstack\/` tree/);
  assert.match(text, /worktree remove --force/);
});

test('origin/ prefixed remotes classify against named origin/main without requiring local branches', () => {
  const dir = path.join(os.tmpdir(), `cmdr-census-origin-${process.pid}-${Date.now()}`);
  cloneLocal(fixtureDir, dir);
  git(dir, ['config', 'core.hooksPath', '/dev/null']);
  git(dir, [
    'fetch',
    '-q',
    'origin',
    'feat/async-execution-runtime:feat/async-execution-runtime',
    'cursor/che-222-screenshot-hop-auth-b40f:cursor/che-222-screenshot-hop-auth-b40f',
  ]);
  try {
    git(dir, ['update-ref', 'refs/remotes/origin/main', 'main']);
    git(dir, [
      'update-ref',
      'refs/remotes/origin/feat/async-execution-runtime',
      'feat/async-execution-runtime',
    ]);
    git(dir, [
      'update-ref',
      'refs/remotes/origin/cursor/che-222-screenshot-hop-auth-b40f',
      'cursor/che-222-screenshot-hop-auth-b40f',
    ]);
    git(dir, ['branch', '-D', 'feat/async-execution-runtime']);
    git(dir, ['branch', '-D', 'cursor/che-222-screenshot-hop-auth-b40f']);
    const result = classifyUniqueRefs({
      repoDir: dir,
      baseRef: 'origin/main',
      refs: [
        'origin/feat/async-execution-runtime',
        'origin/cursor/che-222-screenshot-hop-auth-b40f',
      ],
      pullRequests: {
        'cursor/che-222-screenshot-hop-auth-b40f': [90],
      },
    });
    const rows = byRef(result.refs);
    assert.equal(rows.get('feat/async-execution-runtime').class, 'B');
    assert.equal(rows.get('cursor/che-222-screenshot-hop-auth-b40f').class, 'A');
    assert.deepEqual(rows.get('cursor/che-222-screenshot-hop-auth-b40f').prs, [90]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CONCEPTS defines unique-diff, linked worktree, recovery, and stack procedure', () => {
  const text = fs.readFileSync(path.join(ROOT, 'CONCEPTS.md'), 'utf8');
  assert.match(text, /### unique-diff uniqueness/);
  assert.match(text, /### linked worktree/);
  assert.match(text, /### recovery branch/);
  assert.match(text, /### stack procedure/);
  assert.match(text, /Owners stop at STACK-READY/);
  assert.doesNotMatch(text, /pstack plugin is required/);
  assert.doesNotMatch(text, /enable Compound Engineering in git/);
});
