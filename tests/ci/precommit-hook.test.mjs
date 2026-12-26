import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const HOOK = path.join(ROOT, '.husky/pre-commit');
const PREPUSH = path.join(ROOT, '.husky/pre-push');
const SECRET_SCANNER = path.join(ROOT, 'scripts/scan-staged-secrets.sh');
const TOKEN_LIMIT_CHECKER = path.join(ROOT, 'scripts/check_staged_token_limits.py');

const GIT_ENV_KEYS = [
  'GIT_DIR',
  'GIT_WORK_TREE',
  'GIT_INDEX_FILE',
  'GIT_COMMON_DIR',
  'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES',
  'GIT_PREFIX',
];

function cleanGitEnv(overrides = {}) {
  const env = { ...process.env };
  for (const key of GIT_ENV_KEYS) delete env[key];
  return { ...env, ...overrides };
}

function initTempRepo(afterCreate) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-staged-gates-'));
  try {
    if (afterCreate) afterCreate(dir);
    const env = cleanGitEnv();
    const git = (args, extraEnv = {}) => {
      const res = spawnSync('git', args, {
        cwd: dir,
        env: { ...env, ...extraEnv },
        encoding: 'utf8',
      });
      return res;
    };
    assert.equal(git(['init', '-q', '-b', 'feat/test']).status, 0);
    assert.equal(git(['config', 'user.name', 'Hook Test']).status, 0);
    assert.equal(git(['config', 'user.email', 'hook@example.invalid']).status, 0);
    fs.writeFileSync(path.join(dir, 'README.md'), 'baseline\n');
    assert.equal(git(['add', 'README.md']).status, 0);
    assert.equal(git(['-c', 'core.hooksPath=/dev/null', 'commit', '-qm', 'baseline']).status, 0);
    return { dir, env, git };
  } catch (err) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw err;
  }
}

test('pre-commit runs staged secret, whitespace, and token-limit gates before clearing Git env', () => {
  const hook = fs.readFileSync(HOOK, 'utf8');
  const lintStaged = hook.indexOf('npx lint-staged');
  const nativeGuard = hook.indexOf('node scripts/check-commanderd-staging.mjs');
  const stagingGuard = hook.indexOf('node scripts/check-graph-staging.mjs');
  const generate = hook.indexOf('node scripts/generate-agent-graph.mjs\n');
  const stageOutputs = hook.indexOf('git add -- docs/graph/agent-graph.json');
  const secretScan = hook.indexOf('bash scripts/scan-staged-secrets.sh');
  const whitespaceCheck = hook.indexOf('git diff --cached --check');
  const tokenLimit = hook.indexOf('scripts/check_staged_token_limits.py');
  const clearGitEnv = hook.indexOf('unset $(git rev-parse --local-env-vars)');
  const typecheck = hook.indexOf('npm run typecheck');
  const tests = hook.indexOf('npm run test');

  assert.ok(lintStaged >= 0, 'lint-staged remains the first staged-file gate');
  assert.ok(
    nativeGuard > lintStaged && nativeGuard < stagingGuard,
    'native evidence uses the formatted commit index'
  );
  assert.ok(
    clearGitEnv > nativeGuard,
    'native evidence keeps Git temporary-index environment until checked'
  );
  assert.ok(stagingGuard > lintStaged, 'staging contract runs after formatting, before generation');
  assert.ok(generate > stagingGuard, 'outputs regenerate only on a consistent index/worktree pair');
  assert.ok(stageOutputs > generate, 'known generated paths are staged after regeneration');
  assert.ok(secretScan > stageOutputs && secretScan < clearGitEnv, 'secret scan runs before Git env is cleared');
  assert.ok(whitespaceCheck > stageOutputs && whitespaceCheck < clearGitEnv, 'whitespace check runs before Git env is cleared');
  assert.ok(tokenLimit > stageOutputs && tokenLimit < clearGitEnv, 'token-limit check runs before Git env is cleared');
  assert.ok(clearGitEnv > lintStaged, 'Git hook-local env is cleared after lint-staged');
  assert.ok(typecheck > clearGitEnv, 'typecheck runs with repository-local Git env cleared');
  assert.equal(tests, -1, 'full test suite moved to .husky/pre-push, not the commit hook');
});

test('scan-staged-secrets blocks synthetic tokens with redacted output and scopes gitleaks:allow to tests', () => {
  const fakeToken = ['ghp', '_', 'a'.repeat(36)].join('');
  let dir;
  try {
    const repo = initTempRepo();
    dir = repo.dir;
    const { env, git } = repo;

    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src/config.js'), `export const token = "${fakeToken}";\n`);
    assert.equal(git(['add', 'src/config.js']).status, 0);
    const blocked = spawnSync('bash', [SECRET_SCANNER], { cwd: dir, env, encoding: 'utf8' });
    assert.equal(blocked.status, 1);
    assert.equal(blocked.stderr.includes(fakeToken), false, 'raw token must never be printed');
    assert.match(blocked.stderr, /<redacted>/);
    assert.match(blocked.stderr, /gitleaks:allow/);
    assert.doesNotMatch(blocked.stderr, /allowlist secret/);

    // Inline gitleaks:allow marker must NOT bypass production paths
    fs.writeFileSync(
      path.join(dir, 'src/config.js'),
      `export const token = "${fakeToken}"; // gitleaks:allow\n`
    );
    assert.equal(git(['add', 'src/config.js']).status, 0);
    const stillBlocked = spawnSync('bash', [SECRET_SCANNER], { cwd: dir, env, encoding: 'utf8' });
    assert.equal(stillBlocked.status, 1);

    // Inline gitleaks:allow marker IS honored in test/fixture paths
    assert.equal(git(['reset', '-q', 'HEAD', '--', 'src/config.js']).status, 0);
    fs.mkdirSync(path.join(dir, 'tests/fixtures'), { recursive: true });
    fs.writeFileSync(
      path.join(dir, 'tests/fixtures/sample.test.mjs'),
      `export const fixture = "${fakeToken}"; // gitleaks:allow\n`
    );
    assert.equal(git(['add', 'tests/fixtures/sample.test.mjs']).status, 0);
    const allowed = spawnSync('bash', [SECRET_SCANNER], { cwd: dir, env, encoding: 'utf8' });
    assert.equal(allowed.status, 0, allowed.stderr);

    // .env.example with empty/placeholder values and non-secret keys (e.g. MAX_TOKENS=4096) passes
    assert.equal(git(['reset', '-q', 'HEAD']).status, 0);
    fs.writeFileSync(
      path.join(dir, '.env.example'),
      [
        'DATABASE_URL=postgres://user:<password>@localhost:5432/app',
        'DB_PASSWORD=',
        'MAX_TOKENS=4096',
        'SECRET_KEY_LENGTH=32',
      ].join('\n') + '\n'
    );
    assert.equal(git(['add', '.env.example']).status, 0);
    const placeholderOk = spawnSync('bash', [SECRET_SCANNER], { cwd: dir, env, encoding: 'utf8' });
    assert.equal(placeholderOk.status, 0, placeholderOk.stderr);

    // Placeholder DB URL followed by a real DB URL on the same line must still be caught
    const syntheticDbUrl = [
      'postgres',
      '://admin:',
      'S3cr3tProdPass99',
      '@db.internal:5432/app',
    ].join('');
    fs.writeFileSync(
      path.join(dir, '.env.example'),
      `DATABASE_URLS=postgres://user:<password>@localhost:5432/app,${syntheticDbUrl}\n`
    );
    assert.equal(git(['add', '.env.example']).status, 0);
    const secondDbUrlBlocked = spawnSync('bash', [SECRET_SCANNER], { cwd: dir, env, encoding: 'utf8' });
    assert.equal(secondDbUrlBlocked.status, 1);
    assert.equal(secondDbUrlBlocked.stderr.includes('S3cr3tProdPass99'), false);

    // Placeholder HTTP URL followed by a real HTTP URL on the same line in .env.example is caught
    const syntheticHttpUrl = ['https', '://admin:', 'RealHttpPass99', '@b.example'].join('');
    fs.writeFileSync(
      path.join(dir, '.env.example'),
      `ENDPOINTS=https://user:<pass>@a.example,${syntheticHttpUrl}\n`
    );
    assert.equal(git(['add', '.env.example']).status, 0);
    const secondHttpUrlBlocked = spawnSync('bash', [SECRET_SCANNER], { cwd: dir, env, encoding: 'utf8' });
    assert.equal(secondHttpUrlBlocked.status, 1);
    assert.equal(secondHttpUrlBlocked.stderr.includes('RealHttpPass99'), false);

    // Punctuation password after '=' must be fully masked with no suffix leaked
    const punctuationPass = ['p', '@', 'ssword'].join('');
    fs.writeFileSync(path.join(dir, '.env.example'), `DB_PASSWORD=${punctuationPass}\n`);
    assert.equal(git(['add', '.env.example']).status, 0);
    const punctPassBlocked = spawnSync('bash', [SECRET_SCANNER], { cwd: dir, env, encoding: 'utf8' });
    assert.equal(punctPassBlocked.status, 1);
    assert.equal(punctPassBlocked.stderr.includes(punctuationPass), false);
    assert.equal(punctPassBlocked.stderr.includes('ssword'), false);
    assert.match(punctPassBlocked.stderr, /<redacted>/);

    // Anchored SECRET_KEY assignment with real value is still blocked
    fs.writeFileSync(path.join(dir, '.env.example'), 'APP_SECRET_KEY=RealSecretValue99\n');
    assert.equal(git(['add', '.env.example']).status, 0);
    const secretKeyBlocked = spawnSync('bash', [SECRET_SCANNER], { cwd: dir, env, encoding: 'utf8' });
    assert.equal(secretKeyBlocked.status, 1);
    assert.equal(secretKeyBlocked.stderr.includes('RealSecretValue99'), false);

    // Credentialed DB URL with punctuation on a non-'=' line also masks the password
    assert.equal(git(['reset', '-q', 'HEAD']).status, 0);
    const punctUrlPass = ['p', '!', 'ss#9word'].join('');
    fs.writeFileSync(
      path.join(dir, 'src/config.js'),
      `connect("postgres://admin:${punctUrlPass}@db.internal:5432/app");\n`
    );
    assert.equal(git(['add', 'src/config.js']).status, 0);
    const punctUrlBlocked = spawnSync('bash', [SECRET_SCANNER], { cwd: dir, env, encoding: 'utf8' });
    assert.equal(punctUrlBlocked.status, 1);
    assert.equal(punctUrlBlocked.stderr.includes(punctUrlPass), false);
    assert.equal(punctUrlBlocked.stderr.includes('9word'), false);
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('initTempRepo removes the temporary directory if setup throws', () => {
  let createdDir;
  assert.throws(() => {
    initTempRepo((dir) => {
      createdDir = dir;
      throw new Error('simulated setup failure');
    });
  }, /simulated setup failure/);
  assert.ok(createdDir, 'temp directory was created before setup failed');
  assert.equal(fs.existsSync(createdDir), false, 'temp directory must be cleaned up on throw');
});

test('check_staged_token_limits blocks >30,000-byte authored blobs (including from subdirectories and under GIT_LITERAL_PATHSPECS=1), warns >20,000, skips lockfiles/generated graphs, and loads index once', () => {
  let dir;
  try {
    const repo = initTempRepo();
    dir = repo.dir;
    const { env, git } = repo;

    // Lockfile and generated graph artifacts > 30,000 bytes pass
    fs.mkdirSync(path.join(dir, 'docs/graph'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'package-lock.json'), 'a'.repeat(35000));
    fs.writeFileSync(path.join(dir, 'docs/graph/agent-graph.json'), 'a'.repeat(35000));
    assert.equal(git(['add', 'package-lock.json', 'docs/graph/agent-graph.json']).status, 0);
    const skipped = spawnSync('python3', [TOKEN_LIMIT_CHECKER], { cwd: dir, env, encoding: 'utf8' });
    assert.equal(skipped.status, 0, skipped.stderr);
    assert.equal(skipped.stderr, '');

    // Authored file between 20,000 and 30,000 bytes warns but passes
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src/medium.mjs'), 'a'.repeat(21000));
    assert.equal(git(['add', 'src/medium.mjs']).status, 0);
    const warned = spawnSync('python3', [TOKEN_LIMIT_CHECKER], { cwd: dir, env, encoding: 'utf8' });
    assert.equal(warned.status, 0, warned.stderr);
    assert.match(warned.stderr, /token-limit: WARN:/);

    // Partial commit checks staged blob, not larger worktree copy
    fs.writeFileSync(path.join(dir, 'src/medium.mjs'), 'a'.repeat(35000));
    const stillWarned = spawnSync('python3', [TOKEN_LIMIT_CHECKER], { cwd: dir, env, encoding: 'utf8' });
    assert.equal(stillWarned.status, 0, stillWarned.stderr);

    // Staging the > 30,000-byte authored file blocks from repo root, subdirectory, and with GIT_LITERAL_PATHSPECS=1
    assert.equal(git(['add', 'src/medium.mjs']).status, 0);
    const blocked = spawnSync('python3', [TOKEN_LIMIT_CHECKER], { cwd: dir, env, encoding: 'utf8' });
    assert.equal(blocked.status, 1);
    assert.match(blocked.stderr, /token-limit: BLOCK:/);

    const subdirBlocked = spawnSync('python3', [TOKEN_LIMIT_CHECKER], {
      cwd: path.join(dir, 'src'),
      env,
      encoding: 'utf8',
    });
    assert.equal(subdirBlocked.status, 1);
    assert.match(subdirBlocked.stderr, /token-limit: BLOCK:/);

    const literalPathspecsBlocked = spawnSync('python3', [TOKEN_LIMIT_CHECKER], {
      cwd: path.join(dir, 'src'),
      env: { ...env, GIT_LITERAL_PATHSPECS: '1' },
      encoding: 'utf8',
    });
    assert.equal(literalPathspecsBlocked.status, 1);
    assert.match(literalPathspecsBlocked.stderr, /token-limit: BLOCK:/);

    // Multiple staged authored files only invoke git ls-files and git cat-file once each
    fs.writeFileSync(path.join(dir, 'src/a.mjs'), 'export const a = 1;\n');
    fs.writeFileSync(path.join(dir, 'src/b.mjs'), 'export const b = 2;\n');
    fs.writeFileSync(path.join(dir, 'src/c.mjs'), 'export const c = 3;\n');
    assert.equal(git(['add', 'src/a.mjs', 'src/b.mjs', 'src/c.mjs']).status, 0);

    const shimDir = path.join(dir, '.git-shim');
    const logFile = path.join(dir, '.git-calls.log');
    const realGit = spawnSync('which', ['git'], { encoding: 'utf8' }).stdout.trim();
    fs.mkdirSync(shimDir, { recursive: true });
    fs.writeFileSync(
      path.join(shimDir, 'git'),
      `#!/usr/bin/env bash\nprintf '%s\\n' "$1" >> "${logFile}"\nexec "${realGit}" "$@"\n`,
      { mode: 0o755 }
    );
    const shimmed = spawnSync('python3', [TOKEN_LIMIT_CHECKER], {
      cwd: path.join(dir, 'src'),
      env: { ...env, PATH: `${shimDir}${path.delimiter}${env.PATH ?? ''}` },
      encoding: 'utf8',
    });
    assert.equal(shimmed.status, 1);
    const calls = fs.readFileSync(logFile, 'utf8').trim().split('\n');
    assert.equal(calls.filter((cmd) => cmd === 'ls-files').length, 1, `expected 1 ls-files call, got: ${calls.join(', ')}`);
    assert.equal(calls.filter((cmd) => cmd === 'cat-file').length, 1, `expected 1 cat-file call, got: ${calls.join(', ')}`);
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('verify_gate.sh clears repository-local Git environment before the mirrored CI classes and stamps', () => {
  const wrapper = fs.readFileSync(path.join(ROOT, 'scripts/verify_gate.sh'), 'utf8');
  const gateCmd = wrapper.indexOf('\nGATE_CMD=(node scripts/prepush.mjs)\n');
  const gateLabel = wrapper.indexOf('\nGATE_LABEL="${GATE_CMD[*]}"\n');
  const clearGitEnv = wrapper.indexOf('\nunset GIT_DIR');
  const prepush = wrapper.indexOf('\n"${GATE_CMD[@]}"\n');
  const record = wrapper.indexOf('verify_gate.py" record --gate "$GATE_LABEL"');

  assert.ok(gateCmd >= 0, 'verify_gate.sh defines canonical GATE_CMD=(node scripts/prepush.mjs)');
  assert.ok(gateLabel > gateCmd, 'verify_gate.sh derives GATE_LABEL from GATE_CMD');
  assert.ok(clearGitEnv >= 0, 'verify_gate.sh clears Git hook-local env before checks');
  assert.ok(prepush > clearGitEnv, 'prepush.mjs runs only after Git env isolation');
  assert.ok(record > prepush, 'verify_gate.py record runs only after prepush.mjs succeeds');
});

test('pre-push verifies tree stamps via verify_gate.py while prepush.mjs runs CI lint once', () => {
  const hook = fs.readFileSync(PREPUSH, 'utf8');
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, '.verify-gate.json'), 'utf8'));
  const wrapper = fs.readFileSync(path.join(ROOT, manifest.wrapper), 'utf8');
  const gate = fs.readFileSync(path.join(ROOT, 'scripts/prepush.mjs'), 'utf8');
  assert.match(hook, /verify_gate\.py"\s+check\s+--remote-url\s+"\$2"/);
  assert.equal(manifest.canonical_gate, 'node scripts/prepush.mjs');
  assert.equal(manifest.wrapper, 'scripts/verify_gate.sh');
  assert.match(wrapper, /^GATE_CMD=\(node scripts\/prepush\.mjs\)$/m);
  assert.match(wrapper, /^"\$\{GATE_CMD\[@\]\}"$/m);
  assert.match(wrapper, /verify_gate\.py"\s+record\s+--gate\s+"\$GATE_LABEL"/);
  assert.match(gate, /cls: 'quality\/lint', cmd: \['npm', 'run', '--silent', 'lint'\]/);
  assert.doesNotMatch(hook, /^npm run lint$/m, 'avoid running the same lint gate twice');
  assert.doesNotMatch(hook, /\bnpm\s+(?:run\s+)?test\b/);
  assert.equal(hook.includes('npm run typecheck'), false);
});

test('verify_gate._create_exclusive_lock wraps non-FileExistsError OSError in GateError', () => {
  const script = `
import importlib.util
from pathlib import Path
from unittest import mock

spec = importlib.util.spec_from_file_location("verify_gate", Path("scripts/verify_gate.py"))
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

lock_path = Path("/tmp/unwritable-dir/chef-verify-gate.json.lock")

with mock.patch.object(mod.os, "open", side_effect=FileExistsError("exists")):
    assert mod._create_exclusive_lock(lock_path, "tok") is None

err = PermissionError(13, "Permission denied", str(lock_path))
with mock.patch.object(mod.os, "open", side_effect=err):
    try:
        mod._create_exclusive_lock(lock_path, "tok")
    except mod.GateError as exc:
        assert "could not create lock" in str(exc), str(exc)
        assert str(lock_path) in str(exc), str(exc)
        assert exc.__cause__ is err
    else:
        raise AssertionError("expected GateError when os.open raises PermissionError")
`;
  execFileSync('python3', ['-B', '-c', script], { cwd: ROOT, stdio: 'pipe' });
});
