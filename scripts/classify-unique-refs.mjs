#!/usr/bin/env node
/**
 * Unique-diff census: class A/B/C versus a named base.
 * Ahead-count and three-dot leftover patches are not uniqueness.
 * Live `gh` is optional and is never an npm test dependency.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GRAPH_OUTPUTS } from './agent-graph-inputs.mjs';

export const FOUNDATION_LEFTOVER_REFS = Object.freeze([
  'feat/async-execution-runtime',
  'feat/async-execution-scheduler',
  'feat/execution-workspace-adapter',
  'fix/canary-mcp-transport-hardening',
  'fix/57-canary-clients',
  'fix/issue-56-execution-budget',
  'fix/gro2-1727-pr-artifact-trust',
  'pr71-autopilot-1788736965',
  'pr-53-canary-collector',
  'joep/che-199-runtime-canary-collector',
  'feat/gro2-1724-ai-runtime-observability',
  'fix/native-task-stdin-eof-20260909', // allowlist secret:sk-stdin-eof-20260909
  'release/v0.2.1',
  'fix/v0.2.2-self-contained',
  'chore/canonical-project-root-20260906',
  'chore/commander-heavy-runner-dedup',
  'fix/ci-trust-lane-routing',
  'docs/commander-extensibility-boundary',
  'feat/che-243-standalone-boundary',
  'feat/execution-identity-envelope-20260906',
  'fix/56-request-scoped-budget',
  'fix/canary-fixture-http-boundary-20260906',
  'fix/artifact-builder-isolation',
  'fix/pr68-same-sha-release-tree',
  'publish-6844bbca-20260911',
  'publish-74bf5a88-20260911',
  'docs/commander-github-wiki',
  'docs/truth-sync-20260902',
  'fix/ci-codeql-adv-main-weekly',
  'fix/ci-smoke-lane-20260911',
  'fix/codeql-node-runtime-20260911',
]);

export const MERGED_PR_LEFTOVER_REFS = Object.freeze([
  {
    pr: 81,
    refs: ['feat/foundation-reconciliation', 'fix/foundation-convergence-20260911'],
  },
  {
    pr: 83,
    refs: ['feat/chatgpt-app', 'feat/chatgpt-app-foundation-20260911'],
  },
  {
    pr: 88,
    refs: ['feat/oauth-introspection', 'feat/oauth-introspection-20260911'],
  },
]);

export const HOLD_WITHOUT_PR_REFS = Object.freeze(['fix/daytona-computer-use-readiness']);

// The CI failure workflow writes this branch as an independent data store.
// Its ahead count is operational history, never a product integration backlog.
export const OPERATIONAL_REFS = Object.freeze(['ci-failure-ledger']);

export const PARKED_M5_REFS = Object.freeze([
  'cursor/che-191-workload-identity-b40f',
  'cursor/che-192-placement-lease-b40f',
  'cursor/che-193-evidence-refs-b40f',
]);

export const M5_PACKAGE_JSON_UNION = Object.freeze({
  lintFragments: Object.freeze([
    'packages/policy/src/workload.js',
    'packages/policy/src/ledger.js',
    'packages/targets/src/placement.js',
    'packages/targets/src/placement-lease.js',
    'packages/evidence/src/index.js',
  ]),
  testGlobs: Object.freeze(['tests/evidence/*.test.mjs']),
  scripts: Object.freeze(['test:evidence']),
});

const SETTINGS_PATH = '.cursor/settings.json';

export function normalizeRef(name) {
  return String(name ?? '')
    .trim()
    .replace(/^refs\/heads\//, '')
    .replace(/^refs\/remotes\/[^/]+\//, '')
    .replace(/^origin\//, '');
}

export function isRecoveryRef(name) {
  return normalizeRef(name).startsWith('recovery/');
}

export function isOperationalRef(name) {
  return OPERATIONAL_REFS.includes(normalizeRef(name));
}

function leftoverPr(ref) {
  const name = normalizeRef(ref);
  return MERGED_PR_LEFTOVER_REFS.find((row) => row.refs.includes(name)) ?? null;
}

function isFoundationLeftover(ref, extra = []) {
  const name = normalizeRef(ref);
  return FOUNDATION_LEFTOVER_REFS.includes(name) || extra.includes(name);
}

function gitRaw(repoDir, args) {
  return spawnSync('git', ['-C', repoDir, ...args], { encoding: 'utf8' });
}

function git(repoDir, args) {
  const result = gitRaw(repoDir, args);
  if (result.status !== 0) {
    throw new Error(`git ${args.join(' ')}\n${result.stderr}${result.stdout}`);
  }
  return result.stdout.trim();
}

export function resolveGitRef(repoDir, rawRef) {
  const name = String(rawRef ?? '').trim();
  if (!name) throw new Error('ref is required');
  const normalized = normalizeRef(name);
  const candidates = [name, normalized, `origin/${normalized}`];
  const seen = new Set();
  for (const candidate of candidates) {
    if (!candidate || seen.has(candidate)) continue;
    seen.add(candidate);
    const result = gitRaw(repoDir, ['rev-parse', '--verify', '--quiet', `${candidate}^{commit}`]);
    if (result.status === 0 && result.stdout.trim()) return candidate;
  }
  throw new Error(`unknown ref ${rawRef}`);
}

function parseNumstatZ(text) {
  const rows = [];
  const fields = text.split('\0');
  for (let index = 0; index < fields.length;) {
    const header = fields[index++];
    if (!header) continue;
    const [addedRaw, deletedRaw, ...pathParts] = header.split('\t');
    let filePath = pathParts.join('\t');
    let previousPath = null;
    if (filePath === '') {
      previousPath = fields[index++] ?? '';
      filePath = fields[index++] ?? '';
      if (!previousPath || !filePath) {
        throw new Error('malformed rename/copy row from git diff --numstat -z');
      }
    }
    rows.push({
      path: filePath,
      ...(previousPath ? { previousPath } : {}),
      added: addedRaw === '-' ? 0 : Number(addedRaw),
      deleted: deletedRaw === '-' ? 0 : Number(deletedRaw),
    });
  }
  return rows;
}

function isSettingsPath(filePath) {
  return filePath === SETTINGS_PATH || filePath.endsWith(`/${SETTINGS_PATH}`);
}

// Regenerated graph outputs are derived artifacts, not unique behavior. A
// branch whose only remaining diff is stale generated output must not be
// classified unique: regenerate from main instead of opening a PR.
function isGeneratedGraphPath(filePath) {
  return GRAPH_OUTPUTS.includes(filePath);
}

export function analyzeTwoDot({ repoDir, baseRef, ref }) {
  const gitBase = resolveGitRef(repoDir, baseRef);
  const gitRef = resolveGitRef(repoDir, ref);
  const mergeBase = git(repoDir, ['merge-base', gitBase, gitRef]);
  const branchPaths = git(repoDir, ['diff', '--name-only', '-z', mergeBase, gitRef])
    .split('\0')
    .filter(Boolean);
  const branchPathSet = new Set(branchPaths);
  const twoDotRows = parseNumstatZ(
    git(repoDir, ['diff', '--numstat', '-z', `${gitBase}..${gitRef}`])
  );
  const restricted = twoDotRows.filter((row) => branchPathSet.has(row.path));
  const threeDotPaths = git(repoDir, ['diff', '--name-only', '-z', `${gitBase}...${gitRef}`])
    .split('\0')
    .filter(Boolean);
  const addsOnBranchPaths = restricted.filter((row) => row.added > 0);
  const productAdds = addsOnBranchPaths.filter(
    (row) => !isSettingsPath(row.path) && !isGeneratedGraphPath(row.path)
  );
  const settingsAdds = addsOnBranchPaths.filter((row) => isSettingsPath(row.path));
  const generatedAdds = addsOnBranchPaths.filter((row) => isGeneratedGraphPath(row.path));
  const settingsOnBranch = branchPaths.some((filePath) => isSettingsPath(filePath));
  const settingsRemaining = restricted.some((row) => isSettingsPath(row.path));
  const netAdditiveProduct = productAdds.some((row) => row.added > row.deleted);
  return {
    mergeBase,
    branchPaths,
    twoDotRows,
    restricted,
    threeDotEmpty: threeDotPaths.length === 0,
    addsBehavior: productAdds.length > 0,
    addsSettingsOnly: productAdds.length === 0 && settingsAdds.length > 0,
    addsGeneratedOnly: productAdds.length === 0 && generatedAdds.length > 0,
    netAdditiveProduct,
    deletesMainOwned: twoDotRows.some((row) => row.deleted > 0),
    touchesSettings: twoDotRows.some((row) => isSettingsPath(row.path)),
    settingsOnBranch,
    settingsRemaining,
    twoDotEmpty: twoDotRows.length === 0,
  };
}

export function naiveUniqueness({ repoDir, baseRef, ref }) {
  const gitBase = resolveGitRef(repoDir, baseRef);
  const gitRef = resolveGitRef(repoDir, ref);
  const aheadRaw = gitRaw(repoDir, ['rev-list', '--count', `${gitBase}..${gitRef}`]);
  if (aheadRaw.status !== 0) {
    throw new Error(aheadRaw.stderr || `rev-list ${baseRef}..${ref}`);
  }
  const ahead = Number(aheadRaw.stdout.trim());
  const behind = Number(git(repoDir, ['rev-list', '--count', `${gitRef}..${gitBase}`]));
  const analysis = analyzeTwoDot({ repoDir, baseRef, ref });
  return {
    ahead,
    behind,
    threeDotEmpty: analysis.threeDotEmpty,
    twoDotAddsBehavior: analysis.addsBehavior || analysis.addsSettingsOnly,
    aheadCountWouldMarkUnique: ahead > 0,
    threeDotWouldMarkUnique: !analysis.threeDotEmpty,
  };
}

function attachedPrs(ref, pullRequests, merged) {
  const name = normalizeRef(ref);
  const fromMap = pullRequests[name] ?? pullRequests[ref] ?? [];
  const list = [...fromMap];
  if (merged && !list.includes(merged.pr)) list.push(merged.pr);
  return [...new Set(list)].sort((a, b) => a - b);
}

function dispositionForClassA(ref, holdWithoutPr, parked) {
  const name = normalizeRef(ref);
  if (holdWithoutPr.has(name)) return 'hold-without-pr';
  if (parked.has(name)) return 'parked';
  return 'unique';
}

export function isCursorPluginRemote(name) {
  return /^cursor\/.*-8400$/.test(normalizeRef(name));
}

function uniquenessStats(analysis) {
  return {
    threeDotEmpty: analysis.threeDotEmpty,
    twoDotAddsBehavior: analysis.addsBehavior || analysis.addsSettingsOnly,
    netAdditiveProduct: analysis.netAdditiveProduct,
  };
}

function classBPruneEligible(analysis) {
  return analysis.restricted.length === 0;
}

export function classifyUniqueRefs(options) {
  const baseRef = typeof options?.baseRef === 'string' ? options.baseRef.trim() : '';
  if (!baseRef) {
    throw new Error('base ref is required; fail closed instead of comparing against HEAD');
  }
  const repoDir = options.repoDir;
  if (!repoDir) throw new Error('repoDir is required');
  const refs = options.refs ?? [];
  const extraLeftovers = options.foundationLeftovers ?? [];
  const pullRequests = options.pullRequests ?? {};
  const holdWithoutPr = new Set(
    (options.holdWithoutPr ?? HOLD_WITHOUT_PR_REFS).map((name) => normalizeRef(name))
  );
  const parked = new Set((options.parkedRefs ?? PARKED_M5_REFS).map((name) => normalizeRef(name)));

  const classified = refs.map((rawRef) =>
    classifyOne(rawRef, {
      repoDir,
      baseRef,
      extraLeftovers,
      pullRequests,
      holdWithoutPr,
      parked,
    })
  );

  return { baseRef, refs: classified };
}

function classifyOne(rawRef, ctx) {
  const ref = normalizeRef(rawRef);
  if (isRecoveryRef(ref) || isOperationalRef(ref)) {
    return {
      ref,
      class: 'C',
      disposition: 'preserve',
      pruneEligible: false,
      landCandidate: false,
      missingPr: false,
      prs: attachedPrs(ref, ctx.pullRequests, null),
      reason: isOperationalRef(ref)
        ? 'operational data ref owned by CI; preserve before any product diff'
        : 'recovery-by-name before any diff',
      stats: null,
    };
  }

  const merged = leftoverPr(ref);
  const foundationLeftover = isFoundationLeftover(ref, ctx.extraLeftovers);
  const analysis = analyzeTwoDot({
    repoDir: ctx.repoDir,
    baseRef: ctx.baseRef,
    ref,
  });
  const prs = attachedPrs(ref, ctx.pullRequests, merged);

  if (foundationLeftover || merged) {
    return {
      ref,
      class: 'B',
      disposition: 'leftover',
      pruneEligible: classBPruneEligible(analysis),
      landCandidate: false,
      missingPr: false,
      prs,
      reason: foundationLeftover
        ? 'FOUNDATION landed/superseded leftover (#65 table); ahead-count is not uniqueness'
        : `merged PR #${merged.pr} leftover; three-dot stats are not uniqueness`,
      stats: uniquenessStats(analysis),
    };
  }

  if (analysis.addsGeneratedOnly) {
    return {
      ref,
      class: 'B',
      disposition: 'leftover',
      pruneEligible: false,
      landCandidate: false,
      missingPr: false,
      prs,
      reason:
        'remaining unique-diff is regenerated graph output; regenerate from main, do not open a PR',
      stats: uniquenessStats(analysis),
    };
  }

  if (analysis.addsSettingsOnly || (analysis.touchesSettings && !analysis.addsBehavior)) {
    return {
      ref,
      class: 'B',
      disposition: 'leftover',
      pruneEligible: false,
      landCandidate: false,
      missingPr: false,
      prs,
      reason:
        'remaining unique-diff is tracked .cursor/settings.json; not a land candidate and not auto-pruned',
      stats: uniquenessStats(analysis),
    };
  }

  if (!analysis.addsBehavior || !analysis.netAdditiveProduct) {
    const reason =
      !analysis.netAdditiveProduct && analysis.addsBehavior
        ? 'remaining two-dot hunks are not net-additive versus main; not unique behavior'
        : analysis.deletesMainOwned
          ? 'two-dot remaining diff would delete main-owned lines; not class A'
          : 'two-dot unique-diff adds no behavior main lacks';
    return {
      ref,
      class: 'B',
      disposition: 'leftover',
      pruneEligible: classBPruneEligible(analysis),
      landCandidate: false,
      missingPr: false,
      prs,
      reason,
      stats: uniquenessStats(analysis),
    };
  }

  const disposition = dispositionForClassA(ref, ctx.holdWithoutPr, ctx.parked);
  const landCandidate =
    disposition === 'unique' && !analysis.settingsOnBranch && !isCursorPluginRemote(ref);
  return {
    ref,
    class: 'A',
    disposition,
    pruneEligible: false,
    landCandidate,
    missingPr: false,
    prs,
    reason:
      disposition === 'hold-without-pr'
        ? 'additive unique behavior; hold-without-PR is a class A disposition, not a missing-PR defect'
        : disposition === 'parked'
          ? 'additive unique M5 fabric; parked until FOUNDATION unpark'
          : 'two-dot unique-diff adds behavior main does not implement',
    stats: uniquenessStats(analysis),
  };
}

export function assertUniqueSurfaces(rows) {
  const seenRefs = new Set();
  const seenPrs = new Map();
  for (const row of rows) {
    if (seenRefs.has(row.ref)) {
      throw new Error(`duplicate census surface for ref ${row.ref}`);
    }
    seenRefs.add(row.ref);
    for (const pr of row.prs ?? []) {
      if (seenPrs.has(pr)) {
        throw new Error(
          `duplicate GitHub surface: PR #${pr} already attached to ${seenPrs.get(pr)}`
        );
      }
      seenPrs.set(pr, row.ref);
    }
  }
}

export function assertM5Union(union) {
  const lint = new Set(union?.lintFragments ?? []);
  const globs = new Set(union?.testGlobs ?? []);
  const scripts = new Set(union?.scripts ?? []);
  const missing = [];
  for (const fragment of M5_PACKAGE_JSON_UNION.lintFragments) {
    if (!lint.has(fragment)) missing.push(fragment);
  }
  for (const glob of M5_PACKAGE_JSON_UNION.testGlobs) {
    if (!globs.has(glob)) missing.push(glob);
  }
  for (const script of M5_PACKAGE_JSON_UNION.scripts) {
    if (!scripts.has(script)) missing.push(script);
  }
  if (missing.length) {
    throw new Error(`M5 package.json union missing fragments: ${missing.join(', ')}`);
  }
}

function parseArgs(argv) {
  const out = { repo: process.cwd(), base: '', refs: null, json: false };
  for (const arg of argv) {
    if (arg === '--json') {
      out.json = true;
      continue;
    }
    if (arg.startsWith('--repo=')) {
      out.repo = arg.slice('--repo='.length);
      continue;
    }
    if (arg.startsWith('--base=')) {
      out.base = arg.slice('--base='.length);
      continue;
    }
    if (arg.startsWith('--refs=')) {
      const raw = arg.slice('--refs='.length);
      out.refs = raw
        ? raw
            .split(',')
            .map((name) => name.trim())
            .filter(Boolean)
        : [];
      continue;
    }
    if (arg === '--help' || arg === '-h') {
      out.help = true;
    }
  }
  return out;
}

export function listOriginRefs(repoDir) {
  const listed = git(repoDir, ['for-each-ref', '--format=%(refname:short)', 'refs/remotes/origin']);
  return listed
    .split('\n')
    .map((name) => name.trim())
    .filter((name) => {
      const normalized = normalizeRef(name);
      return (
        Boolean(name) &&
        name !== 'origin' &&
        name !== 'origin/HEAD' &&
        name !== 'origin/main' &&
        normalized !== 'HEAD' &&
        normalized !== 'main' &&
        normalized !== 'origin'
      );
    });
}

function main(argv) {
  const args = parseArgs(argv);
  if (args.help) {
    console.log(
      'Usage: node scripts/classify-unique-refs.mjs --base=<named-ref> [--repo=<dir>] [--refs=a,b] [--json]'
    );
    return 0;
  }
  try {
    const refs = args.refs ?? listOriginRefs(args.repo);
    const result = classifyUniqueRefs({
      repoDir: args.repo,
      baseRef: args.base,
      refs,
    });
    const payload = args.json ? `${JSON.stringify(result, null, 2)}\n` : formatTable(result);
    process.stdout.write(payload);
    return 0;
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    return 2;
  }
}

function formatTable(result) {
  const lines = [`base ${result.baseRef}`];
  for (const row of result.refs) {
    const prs = row.prs.length ? ` prs=${row.prs.join(',')}` : '';
    lines.push(
      `${row.class} ${row.ref} ${row.disposition} prune=${row.pruneEligible} land=${row.landCandidate}${prs} ${row.reason}`
    );
  }
  return `${lines.join('\n')}\n`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
