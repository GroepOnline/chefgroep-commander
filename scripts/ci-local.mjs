#!/usr/bin/env node
// Single-truth local & CI verification gate for chefgroep-commander.
// Shared across .githooks/pre-commit (via scripts/ci-local.sh), npm run ci-local,
// npm run ci:local, and .github/workflows/ci.yml (quality and security jobs).
// Fail-closed by design: no bypass or skip flags.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ZERO_SHA = '0'.repeat(40);
export const STAGED_GATES_TARBALL = 'tools/staged-gates/groeponline-staged-gates-1.2.0.tgz';
export const STAGED_GATES_SHA256 =
  '9efde7e4f57474934ebb23fdfc048ee489ec10ea16ebd4df79862ddcb887bc03';
export const VALID_PROFILES = Object.freeze(['full', 'all', 'prepush', 'quality', 'security']);
export const PINNED_VERSIONS = Object.freeze({
  actionlint: '1.7.12',
  gitleaks: '8.24.2',
  zizmor: '1.33.1',
  cargoAudit: '0.23.0',
  auditNpm: '12.2.3',
});

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function parseJqVersion(text) {
  const match = /^jq-(\d+)\.(\d+)/.exec(String(text).trim());
  return match ? { major: Number(match[1]), minor: Number(match[2]) } : null;
}

export function jqSatisfies(version) {
  return Boolean(version) && (version.major > 1 || (version.major === 1 && version.minor >= 7));
}

export function nodeSatisfies(version = process.versions.node) {
  const [major, minor, patch] = String(version).split('.').map(Number);
  return major > 22 || (major === 22 && (minor > 22 || (minor === 22 && patch >= 1)));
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

export function testEnv(baseEnv = process.env) {
  const env = { ...baseEnv };
  for (const key of Object.keys(env)) {
    if (key.startsWith('COMMANDER_')) delete env[key];
  }
  for (const key of ISOLATED_GIT_VARS) delete env[key];
  env.COMMANDER_TEST_ISOLATED = '1';
  env.DESKTOP_COMMANDER_DISABLE_TELEMETRY = '1';
  env.DD_TRACE_ENABLED = 'false';
  return env;
}

export function parsePushLine(line) {
  const parts = String(line).trim().split(/\s+/);
  const remoteSha = parts[3] ?? '';
  if (!/^[0-9a-f]{40}$/.test(remoteSha) || /^0+$/.test(remoteSha)) return null;
  return remoteSha;
}

export function parseToolVersion(tool, text) {
  const firstLine = String(text ?? '')
    .split(/\r?\n/)[0]
    .trim();
  if (!firstLine) return null;
  if (tool === 'actionlint') {
    const match = /^v?(\d+\.\d+\.\d+)(?=$|\s)/.exec(firstLine);
    return match ? match[1] : null;
  }
  if (tool === 'gitleaks') {
    const match = /^(?:gitleaks(?:\s+version)?\s+)?v?(\d+\.\d+\.\d+)(?=$|\s)/i.exec(firstLine);
    return match ? match[1] : null;
  }
  if (tool === 'zizmor') {
    const match = /^zizmor\s+v?(\d+\.\d+\.\d+)(?=$|\s)/i.exec(firstLine);
    return match ? match[1] : null;
  }
  if (tool === 'cargo-audit') {
    const match = /^cargo-audit\s+v?(\d+\.\d+\.\d+)(?=$|\s)/i.exec(firstLine);
    return match ? match[1] : null;
  }
  return null;
}

function normalizeRemotePres(remotePre) {
  if (!remotePre) return [];
  const items = Array.isArray(remotePre) ? remotePre : [remotePre];
  return [...new Set(items.filter((sha) => typeof sha === 'string' && sha.length > 0))];
}

export function pushedRemoteSha({
  profile = 'full',
  env = process.env,
  isTTY = process.stdin.isTTY,
  readStdin = () => readFileSync(0, 'utf8'),
} = {}) {
  if (!['full', 'prepush', 'all'].includes(profile) || env?.CI_LOCAL_HOOK !== 'pre-push' || isTTY) {
    return [];
  }
  try {
    const shas = new Set();
    for (const rawLine of String(readStdin()).split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const sha = parsePushLine(line);
      if (sha) shas.add(sha);
    }
    return [...shas];
  } catch (err) {
    return err ? [] : [];
  }
}

function defaultRun(cmd, args, options = {}) {
  return spawnSync(cmd, args, { encoding: 'utf8', ...options });
}

export function parseArgs(argv = []) {
  let profile = 'full';
  const remotePres = [];
  let indexFile = null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--profile') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) {
        return {
          error: `missing value for --profile (expected: ${VALID_PROFILES.join('|')})`,
        };
      }
      profile = next;
      i += 1;
      continue;
    }
    if (arg.startsWith('--profile=')) {
      profile = arg.slice('--profile='.length);
      continue;
    }
    if (arg === '--all') {
      profile = 'all';
      continue;
    }
    if (arg === '--pre') {
      const next = argv[i + 1];
      if (!next || !/^[0-9a-f]{40}$/.test(next)) {
        return { error: 'invalid or missing 40-char SHA for --pre' };
      }
      remotePres.push(next);
      i += 1;
      continue;
    }
    if (arg === '--index-file') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) {
        return { error: 'missing value for --index-file' };
      }
      indexFile = next;
      i += 1;
      continue;
    }
    if (arg.startsWith('--index-file=')) {
      const value = arg.slice('--index-file='.length);
      if (!value) {
        return { error: 'missing value for --index-file' };
      }
      indexFile = value;
      continue;
    }
    return {
      error: `unknown or disallowed flag "${arg}" (ci-local is fail-closed; no bypass flags exist)`,
    };
  }

  if (!VALID_PROFILES.includes(profile)) {
    return {
      error: `unsupported profile "${profile}" (expected: ${VALID_PROFILES.join('|')})`,
    };
  }
  const remotePre =
    remotePres.length === 0 ? null : remotePres.length === 1 ? remotePres[0] : remotePres;
  return { profile, remotePre, indexFile };
}

export function listWorkflowFiles(root = DEFAULT_ROOT) {
  const dir = path.join(root, '.github/workflows');
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((name) => /\.ya?ml$/.test(name))
    .sort()
    .map((name) => path.join('.github/workflows', name));
}

export function listShellScripts(root = DEFAULT_ROOT, dirs = ['scripts', 'deploy']) {
  const found = [];
  const walk = (relDir) => {
    const absDir = path.join(root, relDir);
    if (!existsSync(absDir)) return;
    for (const entry of readdirSync(absDir, { withFileTypes: true })) {
      const relPath = path.join(relDir, entry.name);
      if (entry.isDirectory()) {
        walk(relPath);
      } else if (entry.isFile() && entry.name.endsWith('.sh')) {
        found.push(relPath);
      }
    }
  };
  for (const dir of dirs) walk(dir);
  return found.sort();
}

function checkPinnedTool(tool, args, expectedVersion, { cwd, env, run }) {
  const res = run(tool, args, { cwd, env });
  const found = res.status === 0 ? parseToolVersion(tool, res.stdout) : null;
  if (found === expectedVersion) return null;
  const foundDetail = found ? ` (found ${found})` : '';
  return `env/${tool}: ${tool} ${expectedVersion} required${foundDetail}; install via: scripts/ci/install-ci-tool.sh ${tool}`;
}

export function preflightTools(
  profile,
  {
    nodeVersion = process.versions.node,
    run = defaultRun,
    env = process.env,
    cwd = DEFAULT_ROOT,
  } = {}
) {
  const problems = [];
  const isFullProfile = profile === 'full' || profile === 'prepush' || profile === 'all';
  const needsQuality = profile === 'quality' || isFullProfile;
  const needsSecurity = profile === 'security' || isFullProfile;
  const needsTests = isFullProfile;

  if (!nodeSatisfies(nodeVersion)) {
    problems.push(
      `env/node: Node >=22.22.1 required, found ${nodeVersion}; install Node >=22.22.1`
    );
  }

  if (needsTests) {
    const jq = run('jq', ['--version'], { cwd, env });
    const parsed = jq.status === 0 ? parseJqVersion(jq.stdout) : null;
    if (!jqSatisfies(parsed)) {
      problems.push(
        'env/jq: jq >=1.7 required; install pinned tool via: scripts/ci/install-ci-tool.sh jq'
      );
    }
  }

  if (needsQuality) {
    const actionlintProblem = checkPinnedTool(
      'actionlint',
      ['-version'],
      PINNED_VERSIONS.actionlint,
      {
        cwd,
        env,
        run,
      }
    );
    if (actionlintProblem) problems.push(actionlintProblem);
    const shellcheck = run('shellcheck', ['--version'], { cwd, env });
    if (shellcheck.status !== 0) {
      problems.push(
        'env/shellcheck: shellcheck required for scripts/ and deploy/ shell lint; install shellcheck (e.g. apt-get install shellcheck or brew install shellcheck)'
      );
    }
  }

  if (needsSecurity) {
    const gitleaksProblem = checkPinnedTool('gitleaks', ['version'], PINNED_VERSIONS.gitleaks, {
      cwd,
      env,
      run,
    });
    if (gitleaksProblem) problems.push(gitleaksProblem);
    const zizmorProblem = checkPinnedTool('zizmor', ['--version'], PINNED_VERSIONS.zizmor, {
      cwd,
      env,
      run,
    });
    if (zizmorProblem) problems.push(zizmorProblem);
    const cargoAuditProblem = checkPinnedTool(
      'cargo-audit',
      ['--version'],
      PINNED_VERSIONS.cargoAudit,
      {
        cwd,
        env,
        run,
      }
    );
    if (cargoAuditProblem) problems.push(cargoAuditProblem);
  }

  return problems;
}

export function resolveAuditNpmEnv(
  baseEnv = process.env,
  { run = defaultRun, cwd = DEFAULT_ROOT } = {}
) {
  const current = run('npm', ['--version'], { cwd, env: baseEnv });
  if (current.status === 0 && String(current.stdout).trim() === PINNED_VERSIONS.auditNpm) {
    return { ok: true, env: baseEnv };
  }

  const installDir = path.join(baseEnv.RUNNER_TEMP || os.tmpdir(), 'commander-audit-npm');
  const binDir = path.join(installDir, 'node_modules', '.bin');
  const auditEnv = {
    ...baseEnv,
    PATH: `${binDir}${path.delimiter}${baseEnv.PATH || ''}`,
  };

  if (existsSync(path.join(binDir, 'npm'))) {
    const cached = run('npm', ['--version'], { cwd, env: auditEnv });
    if (cached.status === 0 && String(cached.stdout).trim() === PINNED_VERSIONS.auditNpm) {
      return { ok: true, env: auditEnv };
    }
  }

  const auditManifestDir = path.join(cwd, 'scripts', 'ci', 'audit-npm');
  const auditPkg = path.join(auditManifestDir, 'package.json');
  const auditLock = path.join(auditManifestDir, 'package-lock.json');
  if (!existsSync(auditPkg) || !existsSync(auditLock)) {
    return {
      ok: false,
      detail: `env/npm-audit: missing lockfile manifest in ${auditManifestDir}`,
    };
  }
  mkdirSync(installDir, { recursive: true });
  copyFileSync(auditPkg, path.join(installDir, 'package.json'));
  copyFileSync(auditLock, path.join(installDir, 'package-lock.json'));

  const install = run(
    'npm',
    ['ci', '--prefix', installDir, '--ignore-scripts', '--no-audit', '--no-fund'],
    { cwd, env: baseEnv }
  );
  if (install.status === 0) {
    const verified = run('npm', ['--version'], { cwd, env: auditEnv });
    if (verified.status === 0 && String(verified.stdout).trim() === PINNED_VERSIONS.auditNpm) {
      return { ok: true, env: auditEnv };
    }
  }

  return {
    ok: false,
    detail: `env/npm-audit: isolated npm@${PINNED_VERSIONS.auditNpm} required for npm-audit-check.mjs; run: mkdir -p "${installDir}" && cp scripts/ci/audit-npm/package.json scripts/ci/audit-npm/package-lock.json "${installDir}/" && npm ci --prefix "${installDir}" --ignore-scripts --no-audit --no-fund`,
  };
}

export function resolveDiffRange({ cwd = DEFAULT_ROOT, env = process.env, run = defaultRun } = {}) {
  const envBase = (env.BASE_SHA || '').trim();
  const envHead = (env.HEAD_SHA || '').trim();

  if (envBase || envHead) {
    const headRes = run('git', ['rev-parse', 'HEAD^{commit}'], { cwd, env });
    if (headRes.status !== 0) {
      return { ok: false, detail: 'unable to resolve HEAD commit' };
    }
    const actualHead = headRes.stdout.trim();
    const headSha = envHead || actualHead;
    if (envHead && actualHead !== envHead) {
      return {
        ok: false,
        detail: `HEAD mismatch: expected ${envHead}, found ${actualHead}`,
      };
    }
    let baseSha = envBase;
    if (!baseSha || baseSha === ZERO_SHA) {
      const parentRes = run('git', ['rev-parse', `${headSha}^`], { cwd, env });
      if (parentRes.status !== 0) {
        return { ok: false, detail: `unable to resolve parent commit for ${headSha}` };
      }
      baseSha = parentRes.stdout.trim();
    }
    const verifyBase = run('git', ['cat-file', '-e', `${baseSha}^{commit}`], { cwd, env });
    if (verifyBase.status !== 0) {
      return { ok: false, detail: `BASE_SHA ${baseSha} is not a valid commit in this checkout` };
    }
    return { ok: true, baseSha, headSha };
  }

  const headRes = run('git', ['rev-parse', 'HEAD^{commit}'], { cwd, env });
  if (headRes.status !== 0) {
    return { ok: false, detail: 'unable to resolve HEAD commit' };
  }
  const headSha = headRes.stdout.trim();

  for (const baseRef of ['origin/main', 'main']) {
    const mb = run('git', ['merge-base', 'HEAD', baseRef], { cwd, env });
    if (mb.status !== 0) continue;
    const baseSha = mb.stdout.trim();
    if (baseSha && baseSha !== headSha) {
      return { ok: true, baseSha, headSha };
    }
    const parent = run('git', ['rev-parse', 'HEAD^'], { cwd, env });
    if (parent.status === 0) {
      return { ok: true, baseSha: parent.stdout.trim(), headSha };
    }
    return { ok: true, baseSha: null, headSha };
  }

  return {
    ok: false,
    detail: 'unable to resolve merge-base against origin/main or main (fail-closed)',
  };
}

export function buildChecks(
  profile,
  { cwd = DEFAULT_ROOT, remotePre = null, workflows = null, shellScripts = null } = {}
) {
  const workflowFiles = workflows ?? listWorkflowFiles(cwd);
  const shFiles = shellScripts ?? listShellScripts(cwd);

  const qualityChecks = [
    { cls: 'quality/lint', cmd: ['npm', 'run', '--silent', 'lint'] },
    { cls: 'quality/typecheck', cmd: ['npm', 'run', '--silent', 'typecheck'] },
    {
      cls: 'quality/agent-graph-syntax',
      cmd: ['node', '--check', 'scripts/generate-agent-graph.mjs'],
    },
    { cls: 'quality/agent-graph', cmd: ['node', 'scripts/generate-agent-graph.mjs', '--check'] },
    { cls: 'quality/convergence', cmd: ['npm', 'run', '--silent', 'check:convergence'] },
    { cls: 'quality/diff-check', kind: 'diff-check' },
    {
      cls: 'quality/actionlint',
      cmd: ['actionlint', '-config-file', '.github/actionlint.yaml', ...workflowFiles],
    },
    { cls: 'quality/repo-hygiene', cmd: ['node', 'scripts/ci/check-repo-hygiene.mjs'] },
    { cls: 'quality/verify-gate', cmd: ['python3', 'scripts/verify_gate.py', 'self-test'] },
    {
      cls: 'quality/wrangler-hardening',
      cmd: ['node', 'scripts/ci/check-wrangler-hardening.mjs', '--check'],
    },
    { cls: 'ci/codeql-upload-gate', cmd: ['node', 'scripts/ci/check-codeql-upload-gate.mjs'] },
    {
      cls: 'quality/shellcheck',
      cmd: ['shellcheck', '--severity=warning', '-x', ...shFiles],
    },
  ];

  const securityChecks = [
    {
      cls: 'security/dependency-audit-provenance',
      cmd: ['node', '--test', 'tests/ci/dependency-audit-provenance.test.mjs'],
    },
    {
      cls: 'security/npm-audit-root',
      cmd: ['node', 'scripts/ci/npm-audit-check.mjs'],
      useAuditNpm: true,
    },
    {
      cls: 'security/npm-audit-mcp-cloudflare',
      cmd: ['node', 'scripts/ci/npm-audit-check.mjs', 'packages/mcp-cloudflare'],
      useAuditNpm: true,
    },
    {
      cls: 'security/npm-audit-chatgpt-sites',
      cmd: ['node', 'scripts/ci/npm-audit-check.mjs', 'integrations/chatgpt-sites-commander'],
      useAuditNpm: true,
    },
    {
      cls: 'security/cargo-audit',
      cmd: ['cargo-audit', 'audit'],
    },
    {
      cls: 'security/gitleaks',
      cmd: ['gitleaks', 'dir', '.', '--no-banner', '--redact', '--exit-code', '1'],
    },
    {
      cls: 'security/zizmor',
      cmd: ['zizmor', '--offline', '--no-progress', ...workflowFiles],
    },
    {
      cls: 'security/workflow-policy',
      cmd: ['python3', 'scripts/lint_workflow_policy.py', '--check'],
    },
    {
      cls: 'security/staged-gates-verify-hooks',
      kind: 'staged-gates-verify-hooks',
    },
    {
      cls: 'security/staged-gates-scan-ci',
      kind: 'staged-gates-scan-ci',
    },
  ];

  if (profile === 'quality') return qualityChecks;
  if (profile === 'security') return securityChecks;

  const remotePres = normalizeRemotePres(remotePre);
  const mergeIntegrityChecks =
    remotePres.length > 0
      ? remotePres.map((sha) => ({
          cls: 'quality/merge-integrity',
          cmd: ['node', 'scripts/check-merge-integrity.mjs', '--pre', sha],
        }))
      : [
          {
            cls: 'quality/merge-integrity',
            cmd: ['node', 'scripts/check-merge-integrity.mjs'],
          },
        ];

  return [
    ...mergeIntegrityChecks,
    { cls: 'quality/version-sync', cmd: ['node', 'scripts/check-version-sync.mjs'] },
    {
      cls: 'readiness/version-tag-ownership',
      cmd: ['node', 'scripts/ci/release-tag-ownership.mjs'],
    },
    ...qualityChecks,
    ...securityChecks,
    { cls: 'security/branch-secrets', kind: 'branch-secrets' },
    { cls: 'node-tests', cmd: ['npm', 'test'], useTestEnv: true },
  ];
}

function recordFailures(entries, { cwd = DEFAULT_ROOT, env = undefined, run = defaultRun } = {}) {
  const opts = env ? { cwd, env } : { cwd };
  const dirRes = run('git', ['rev-parse', '--git-dir'], opts);
  if (dirRes.status !== 0) return;
  const rawDir = dirRes.stdout.trim();
  if (!rawDir) return;
  const gitDir = path.isAbsolute(rawDir) ? rawDir : path.resolve(cwd, rawDir);
  const headRes = run('git', ['rev-parse', 'HEAD'], opts);
  const head = headRes.status === 0 ? headRes.stdout.trim() : '';
  const ts = new Date().toISOString();
  const lines = `${entries.map((entry) => JSON.stringify({ ts, head, ...entry })).join('\n')}\n`;
  appendFileSync(path.join(gitDir, 'prepush-failures.jsonl'), lines);
}

function runDiffCheck({ cwd, env, run, stdio }) {
  const range = resolveDiffRange({ cwd, env, run });
  if (!range.ok) {
    return { status: 1, detail: range.detail };
  }
  const args = range.baseSha
    ? ['diff', '--check', range.baseSha, range.headSha]
    : ['diff', '--check'];
  const res = run('git', args, { cwd, env, stdio });
  return { status: res.status ?? 1, detail: `git ${args.join(' ')}` };
}

export function runStagedGates(
  subcommand,
  { cwd = DEFAULT_ROOT, env = process.env, run = defaultRun, stdio = 'inherit' } = {}
) {
  const tarballPath = path.join(cwd, STAGED_GATES_TARBALL);
  if (!existsSync(tarballPath)) {
    return {
      status: 1,
      detail: `missing pinned staged-gates tarball (${STAGED_GATES_TARBALL})`,
    };
  }
  const actualSha256 = createHash('sha256').update(readFileSync(tarballPath)).digest('hex');
  if (actualSha256 !== STAGED_GATES_SHA256) {
    return {
      status: 1,
      detail: `tarball SHA-256 mismatch for ${STAGED_GATES_TARBALL} (expected ${STAGED_GATES_SHA256}, got ${actualSha256})`,
    };
  }
  let range = null;
  if (subcommand === 'scan-ci') {
    range = resolveDiffRange({ cwd, env, run });
    if (!range.ok) {
      return { status: 1, detail: range.detail };
    }
  }
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'commander-staged-gates-'));
  try {
    const extract = run('tar', ['-xzf', tarballPath, '-C', tmpDir], { cwd, env });
    if (extract.status !== 0) {
      return { status: extract.status ?? 1, detail: `tar -xzf ${STAGED_GATES_TARBALL}` };
    }
    const cliPath = path.join(tmpDir, 'package', 'bin', 'chefgroep-staged-gates.mjs');
    const cliArgs = [cliPath, subcommand];
    if (range?.baseSha && range?.headSha) {
      cliArgs.push('--base', range.baseSha, '--head', range.headSha);
    }
    const res = run(process.execPath, cliArgs, { cwd, env, stdio });
    return { status: res.status ?? 1, detail: `chefgroep-staged-gates ${subcommand}` };
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function runBranchSecrets({
  cwd = DEFAULT_ROOT,
  env = process.env,
  run = defaultRun,
  stdio = 'inherit',
} = {}) {
  const range = resolveDiffRange({ cwd, env, run });
  if (!range.ok) {
    return { status: 1, detail: range.detail };
  }
  const commitRange = range.baseSha ? `${range.baseSha}..${range.headSha}` : range.headSha;
  const args = ['scripts/ci/check-staged-secrets.mjs', '--range', commitRange];
  const res = run('node', args, { cwd, env, stdio });
  return { status: res.status ?? 1, detail: `node ${args.join(' ')}` };
}

export function runCiLocal({
  argv = [],
  profile: forcedProfile = null,
  cwd = DEFAULT_ROOT,
  env = process.env,
  run = defaultRun,
  stdio = 'inherit',
  log = (msg) => console.error(msg),
  remotePre: explicitRemotePre = undefined,
} = {}) {
  const parsed = parseArgs(argv);
  if (parsed.error) {
    log(`ci-local: ${parsed.error}`);
    return 1;
  }

  const profile = forcedProfile || parsed.profile;
  const isLocalFullGate = profile === 'full' || profile === 'prepush' || profile === 'all';
  const isolatedGateEnv = testEnv(env);
  const remotePres = normalizeRemotePres(
    explicitRemotePre !== undefined
      ? explicitRemotePre
      : parsed.remotePre || pushedRemoteSha({ profile, env })
  );

  const problems = preflightTools(profile, { run, env: isolatedGateEnv, cwd });
  if (problems.length > 0) {
    for (const problem of problems) log(`ci-local: ${problem}`);
    if (isLocalFullGate) {
      recordFailures(
        problems.map((problem) => ({ class: problem.split(':')[0], detail: problem })),
        { cwd, env: isolatedGateEnv, run }
      );
    }
    return 1;
  }

  const checks = buildChecks(profile, { cwd, remotePre: remotePres });
  const needsAuditNpm = checks.some((check) => check.useAuditNpm);
  let auditEnv = isolatedGateEnv;
  if (needsAuditNpm) {
    const resolved = resolveAuditNpmEnv(isolatedGateEnv, { run, cwd });
    if (!resolved.ok) {
      log(`ci-local: ${resolved.detail}`);
      if (isLocalFullGate) {
        recordFailures([{ class: 'env/npm-audit', detail: resolved.detail }], {
          cwd,
          env: isolatedGateEnv,
          run,
        });
      }
      return 1;
    }
    auditEnv = resolved.env;
  }

  const failed = [];

  for (const check of checks) {
    if (check.kind === 'diff-check') {
      log(`ci-local: ${check.cls} -> git diff --check`);
      const res = runDiffCheck({ cwd, env: isolatedGateEnv, run, stdio });
      if (res.status !== 0) {
        failed.push({ class: check.cls, detail: res.detail });
      }
      continue;
    }

    if (check.kind === 'branch-secrets') {
      log(`ci-local: ${check.cls} -> node scripts/ci/check-staged-secrets.mjs --range`);
      const res = runBranchSecrets({ cwd, env: isolatedGateEnv, run, stdio });
      if (res.status !== 0) {
        failed.push({ class: check.cls, detail: res.detail });
      }
      continue;
    }

    if (check.kind === 'staged-gates-verify-hooks' || check.kind === 'staged-gates-scan-ci') {
      const subcommand = check.kind === 'staged-gates-verify-hooks' ? 'verify-hooks' : 'scan-ci';
      log(`ci-local: ${check.cls} -> chefgroep-staged-gates ${subcommand}`);
      const res = runStagedGates(subcommand, { cwd, env: isolatedGateEnv, run, stdio });
      if (res.status !== 0) {
        failed.push({ class: check.cls, detail: res.detail });
      }
      continue;
    }

    const preview = check.cmd.join(' ').slice(0, 120);
    log(`ci-local: ${check.cls} -> ${preview}`);
    const checkEnv = check.useAuditNpm ? auditEnv : isolatedGateEnv;
    const res = run(check.cmd[0], check.cmd.slice(1), { cwd, env: checkEnv, stdio });
    if (res.status !== 0) {
      failed.push({ class: check.cls, detail: check.cmd.slice(0, 3).join(' ') });
    }
  }

  if (failed.length > 0) {
    if (isLocalFullGate) {
      recordFailures(failed, { cwd, env: isolatedGateEnv, run });
    }
    log(
      `ci-local: FAILED ${failed.map((item) => item.class).join(', ')} (same classes CI would reject)`
    );
    return 1;
  }

  log(`ci-local: ok (${profile})`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(runCiLocal({ argv: process.argv.slice(2) }));
}
