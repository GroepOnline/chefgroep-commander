#!/usr/bin/env node
// Local mirror of the CI classes that fail most often (agent-graph drift,
// version sync, lint, typecheck, node-tests, runtime preflight). Run by
// .githooks/pre-commit via scripts/ci-local.sh (with .githooks/pre-push
// verifying tree stamps and remote-tip merge integrity). There is no skip flag
// by design: fix the environment or the code, do not bypass the check. Existing
// tests are run, never modified.
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const TEST_FILE = /^tests\/[A-Za-z0-9_./-]+\.test\.mjs$/;

export function parseJqVersion(text) {
  const m = /^jq-(\d+)\.(\d+)/.exec(String(text).trim());
  return m ? { major: Number(m[1]), minor: Number(m[2]) } : null;
}

export function jqSatisfies(version) {
  return Boolean(version) && (version.major > 1 || (version.major === 1 && version.minor >= 7));
}

// Packages without their own tests/ directory must use their verified shared
// test suites. Anything without a known executable-code coverage map runs the
// full suite rather than silently reporting a successful zero-test pre-push.
const PACKAGE_TEST_DIRS = Object.freeze({
  computer: ['tests/targets'],
  'mcp-cloudflare': ['tests/ingress'],
  'ingress-openai-tunnel': ['tests/ingress'],
  'execution-workspace': ['tests/execution'],
  'operator-web': ['tests/browser', 'tests/gateway'],
});

export function focusedTests(changed, exists = existsSync, list = (d) => readdirSync(d)) {
  const found = new Set();
  const addDir = (dir) => {
    if (!exists(dir)) return false;
    const tests = list(dir).filter((name) => name.endsWith('.test.mjs'));
    for (const name of tests) found.add(dir + '/' + name);
    return tests.length > 0;
  };
  for (const file of changed) {
    // local-verify accepts only tests/... paths; standalone script tests need npm test.
    if (/^scripts\/ci\/[^/]+\.test\.mjs$/.test(file)) return null;
    // Manifests can change the runtime of any suite; no safe focused mapping.
    if (['package.json', 'package-lock.json', 'npm-shrinkwrap.json', '.npmrc'].includes(file)) {
      return null;
    }
    if (TEST_FILE.test(file)) {
      if (file.split('/').includes('..')) continue;
      if (!exists(file)) return null;
      found.add(file);
      continue;
    }
    const pkg = /^packages\/([^/]+)\//.exec(file);
    if (pkg) {
      const dirs = PACKAGE_TEST_DIRS[pkg[1]] || ['tests/' + pkg[1]];
      if (!dirs.every(addDir)) return null;
      continue;
    }
    if (
      file.startsWith('scripts/ci/') ||
      file.startsWith('.githooks/') ||
      /^scripts\/(prepush|local-verify|ci-local)\.mjs$/.test(file)
    ) {
      if (!addDir('tests/ci')) return null;
      continue;
    }
    if (file.startsWith('deploy/')) {
      if (!addDir('tests/deploy')) return null;
      continue;
    }
    // docs/WORKSPACE.md is enforced by scripts/workspace-contract.test.cjs,
    // which runs in the full npm test suite rather than local-verify.
    if (file === 'docs/WORKSPACE.md') return null;
    // Only explicitly documentation-only changes can skip Node tests.
    // Workflow YAML, shell/Rust sources, config and unrecognised paths can
    // change CI or runtime behaviour; they must fail closed to the full suite.
    if (/^(?:docs|wiki|droid-wiki)\//.test(file) || /\.mdx?$/.test(file) || file === 'LICENSE')
      continue;
    return null;
  }
  return [...found].sort();
}

function git(args, env = undefined) {
  return spawnSync('git', args, env ? { encoding: 'utf8', env } : { encoding: 'utf8' });
}

// Returns null when no main ref is resolvable: callers must not treat an
// undeterminable scope as an empty scope (that would silently skip checks).
export function mergeBase(gitFn = git, target = 'HEAD') {
  for (const base of ['origin/main', 'main']) {
    const mb = gitFn(['merge-base', target, base]);
    if (mb.status === 0 && mb.stdout.trim()) return mb.stdout.trim();
  }
  return null;
}

export function changedFiles(gitFn = git, base = undefined, target = 'HEAD', indexFile = null) {
  const resolvedBase = base === undefined ? mergeBase(gitFn, target) : base;
  if (!resolvedBase) return null;
  const diffArgs =
    target === 'HEAD'
      ? ['diff', '--name-only', '--cached', resolvedBase]
      : ['diff', '--name-only', resolvedBase, target];
  const diff =
    target === 'HEAD' && indexFile
      ? gitFn(diffArgs, { ...process.env, GIT_INDEX_FILE: indexFile })
      : gitFn(diffArgs);
  if (diff.status === 0) return diff.stdout.split('\n').filter(Boolean);
  return null;
}

const ISOLATED_GIT_VARS = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_PREFIX',
  'GIT_QUARANTINE_PATH',
  'CHEF_COMMIT_INDEX_FILE',
];

export function testEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('COMMANDER_')) delete env[key];
  for (const key of ISOLATED_GIT_VARS) delete env[key];
  env.COMMANDER_TEST_ISOLATED = '1';
  env.DESKTOP_COMMANDER_DISABLE_TELEMETRY = '1';
  // Fleet hosts may inject an APM agent into every Node process (for example
  // Datadog's ld.so.preload launcher, which sets NODE_OPTIONS before the
  // process starts and therefore survives unsetting it here). The egress
  // interceptor must only observe test traffic, so disable vendor tracing for
  // the gate instead of letting host instrumentation fail the suite.
  env.DD_TRACE_ENABLED = 'false';
  return env;
}

export function nodeSatisfies(version = process.versions.node) {
  const [major, minor, patch] = String(version).split('.').map(Number);
  return major > 22 || (major === 22 && (minor > 22 || (minor === 22 && patch >= 1)));
}

// jq >=1.7 is only needed when the run can execute a tests/ci file: on
// --all, on a widened (null) scope, or when the focused set includes one.
export function jqRequired(all, tests) {
  return Boolean(all || tests === null || tests.some((t) => t.startsWith('tests/ci/')));
}

function preflight({ checkJq, base }) {
  const problems = [];
  if (!nodeSatisfies())
    problems.push(`env/node: Node >=22.22.1 required, found ${process.version}`);
  if (!base) {
    problems.push(
      'env/base-ref: cannot resolve merge-base against origin/main or main; fetch origin/main before pushing so branch secret scanning and patch hygiene cannot be bypassed'
    );
  }
  if (checkJq) {
    const jq = spawnSync('jq', ['--version'], { encoding: 'utf8' });
    const version = jq.status === 0 ? parseJqVersion(jq.stdout) : null;
    if (!jqSatisfies(version)) {
      problems.push(
        'env/jq: jq >=1.7 required (tests/ci/bc-publisher-routing.test.mjs); install it, do not bypass'
      );
    }
  }
  return problems;
}

function record(entries) {
  const dir = git(['rev-parse', '--git-dir']).stdout.trim();
  if (!dir) return;
  const head = git(['rev-parse', 'HEAD']).stdout.trim();
  const ts = new Date().toISOString();
  const lines = entries.map((e) => JSON.stringify({ ts, head, ...e })).join('\n') + '\n';
  appendFileSync(path.join(dir, 'prepush-failures.jsonl'), lines);
}

const SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const ZERO_SHA_RE = /^0+$/;

function validSha(sha) {
  return SHA_RE.test(sha) && !ZERO_SHA_RE.test(sha) ? sha : null;
}

// The pre-push hook receives "<local ref> <local sha> <remote ref> <remote sha>"
// on stdin. The remote sha is the exact pre-image the latch must compare
// against; a new branch (all zeros) has no pre-image. Falls back to null when
// run manually, where the script uses the remote-tracking ref instead.
export function parsePushLine(line) {
  const parts = String(line).trim().split(/\s+/);
  return validSha(parts[3] ?? '');
}

export function parsePushStdin(text) {
  const targets = [];
  const seen = new Set();
  for (const rawLine of String(text).split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    const parts = trimmed.split(/\s+/);
    const localSha = validSha(parts[1] ?? '');
    if (!localSha) continue;
    const remotePre = validSha(parts[3] ?? '');
    const key = `${localSha}:${remotePre ?? ''}`;
    if (!seen.has(key)) {
      seen.add(key);
      targets.push({ localSha, remotePre });
    }
  }
  return {
    targets,
    localTargets: targets.map((t) => t.localSha),
    remotePre: targets.find((t) => t.remotePre)?.remotePre ?? null,
  };
}

function readPushStdin() {
  if (process.stdin.isTTY) return '';
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function parseTargetArgs(argv) {
  const targets = [];
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--target') {
      const value = argv[++i];
      if (value) targets.push(value);
    } else if (argv[i].startsWith('--target=')) {
      const value = argv[i].slice('--target='.length);
      if (value) targets.push(value);
    }
  }
  return targets;
}

function parseIndexFileArg(argv) {
  let indexFile = null;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--index-file') {
      const value = argv[++i];
      if (value) indexFile = value;
    } else if (argv[i].startsWith('--index-file=')) {
      const value = argv[i].slice('--index-file='.length);
      if (value) indexFile = value;
    }
  }
  return indexFile;
}

export function buildChecks({
  base = null,
  target = 'HEAD',
  targets = null,
  remotePre = null,
  tests = null,
} = {}) {
  const scanTargets =
    Array.isArray(targets) && targets.length > 0 ? targets : [{ base, target, remotePre }];
  if (scanTargets.some((entry) => !entry?.base || !entry.target)) {
    throw new Error(
      'prepush: cannot build branch checks without a resolvable merge-base (origin/main or main)'
    );
  }
  const checks = [];
  for (const entry of scanTargets) {
    const entryPre = entry.remotePre !== undefined ? entry.remotePre : remotePre;
    checks.push({
      cls: 'quality/merge-integrity',
      cmd: [
        'node',
        'scripts/check-merge-integrity.mjs',
        ...(entry.target !== 'HEAD' ? ['--head', entry.target] : []),
        ...(entryPre ? ['--pre', entryPre] : []),
      ],
    });
  }
  checks.push(
    { cls: 'pr-policy/tests', cmd: ['node', '--test', '.github/scripts/pr-policy.test.mjs'] },
    { cls: 'quality/agent-graph', cmd: ['node', 'scripts/generate-agent-graph.mjs', '--check'] },
    { cls: 'quality/version-sync', cmd: ['node', 'scripts/check-version-sync.mjs'] },
    { cls: 'quality/lint', cmd: ['npm', 'run', '--silent', 'lint'] },
    { cls: 'quality/typecheck', cmd: ['npm', 'run', '--silent', 'typecheck'] },
    { cls: 'quality/convergence', cmd: ['npm', 'run', '--silent', 'check:convergence'] },
    { cls: 'quality/repo-hygiene', cmd: ['node', 'scripts/ci/check-repo-hygiene.mjs'] },
    // ci-failure class guard: require explicit CODEQL_SARIF_UPLOAD_ENABLED
    // opt-in (enabled on public chefgroep-commander; safe local-artifact
    // fallback on private forks/mirrors without GHAS).
    { cls: 'ci/codeql-upload-gate', cmd: ['node', 'scripts/ci/check-codeql-upload-gate.mjs'] },
    // ci-failure class guard: the readiness job fails when product source
    // changes after the version's own tag (solutions/release/
    // version-bump-required-when-the-version-tag-exists.md).
    {
      cls: 'readiness/version-tag-ownership',
      cmd: ['node', 'scripts/ci/release-tag-ownership.mjs'],
    }
  );
  for (const entry of scanTargets) {
    checks.push(
      { cls: 'quality/patch-hygiene', cmd: ['git', 'diff', '--check', entry.base, entry.target] },
      {
        cls: 'security/branch-secrets',
        cmd: [
          'node',
          'scripts/ci/check-staged-secrets.mjs',
          '--range',
          `${entry.base}..${entry.target}`,
        ],
      }
    );
  }
  if (tests === null) {
    checks.push({ cls: 'node-tests', cmd: ['npm', 'test'] });
  } else if (tests.length) {
    checks.push({ cls: 'node-tests', cmd: ['node', 'scripts/local-verify.mjs', ...tests] });
  }
  return checks;
}

export function main(
  argv = process.argv.slice(2),
  {
    gitFn = git,
    recordFn = record,
    pushText = undefined,
    runFn = spawnSync,
    indexFile = undefined,
  } = {}
) {
  const all = argv.includes('--all');
  const cliTargets = parseTargetArgs(argv);
  const commitIndexFile =
    indexFile !== undefined
      ? indexFile
      : parseIndexFileArg(argv) || process.env.CHEF_COMMIT_INDEX_FILE || null;
  const pushInfo = parsePushStdin(pushText === undefined ? readPushStdin() : pushText);
  const targetEntries =
    cliTargets.length > 0
      ? cliTargets.map((target) => ({ target, remotePre: null }))
      : pushInfo.targets.length > 0
        ? pushInfo.targets.map((entry) => ({
            target: entry.localSha,
            remotePre: entry.remotePre,
          }))
        : [{ target: 'HEAD', remotePre: null }];
  const scanTargets = targetEntries.map((entry) => ({
    target: entry.target,
    remotePre: entry.remotePre,
    base: mergeBase(gitFn, entry.target),
  }));
  const allBasesResolved = scanTargets.every((entry) => Boolean(entry.base));
  let changed = null;
  if (allBasesResolved) {
    const fileSet = new Set();
    let diffFailed = false;
    for (const entry of scanTargets) {
      const files = changedFiles(gitFn, entry.base, entry.target, commitIndexFile);
      if (!files) {
        diffFailed = true;
        break;
      }
      for (const file of files) fileSet.add(file);
    }
    changed = diffFailed ? null : [...fileSet];
  }
  // Missing base refs fail closed in preflight; if a diff fails, widen to the
  // full suite rather than skipping tests. jq is required only when a tests/ci
  // file can run.
  const tests = all ? null : changed && focusedTests(changed);
  const problems = preflight({
    checkJq: jqRequired(all, tests),
    base: allBasesResolved ? scanTargets[0].base : null,
  });
  if (problems.length) {
    for (const p of problems) console.error(`prepush: ${p}`);
    recordFn(problems.map((p) => ({ class: p.split(':')[0], detail: p })));
    return 1;
  }
  const checks = buildChecks({ targets: scanTargets, tests });
  const failed = [];
  for (const check of checks) {
    console.error(`prepush: ${check.cls} -> ${check.cmd.join(' ').slice(0, 120)}`);
    const run = runFn(check.cmd[0], check.cmd.slice(1), { stdio: 'inherit', env: testEnv() });
    if (run.status !== 0)
      failed.push({ class: check.cls, detail: check.cmd.slice(0, 3).join(' ') });
  }
  if (failed.length) {
    recordFn(failed);
    console.error(
      `prepush: FAILED ${failed.map((f) => f.class).join(', ')} (same classes CI would reject)`
    );
    return 1;
  }
  console.error('prepush: ok');
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main());
}
