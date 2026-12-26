import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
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

function initTempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-staged-gates-'));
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
  const { dir, env, git } = initTempRepo();
  const fakeToken = ['ghp', '_', 'a'.repeat(36)].join('');
  try {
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

    // .env.example with empty/placeholder values passes, but real DB URLs or passwords fail
    assert.equal(git(['reset', '-q', 'HEAD']).status, 0);
    fs.writeFileSync(
      path.join(dir, '.env.example'),
      'DATABASE_URL=postgres://user:<password>@localhost:5432/app\nDB_PASSWORD=\n'
    );
    assert.equal(git(['add', '.env.example']).status, 0);
    const placeholderOk = spawnSync('bash', [SECRET_SCANNER], { cwd: dir, env, encoding: 'utf8' });
    assert.equal(placeholderOk.status, 0, placeholderOk.stderr);

    const syntheticDbUrl = [
      'postgres',
      '://admin:',
      'S3cr3tProdPass99',
      '@db.internal:5432/app',
    ].join('');
    fs.writeFileSync(path.join(dir, '.env.example'), `DATABASE_URL=${syntheticDbUrl}\n`);
    assert.equal(git(['add', '.env.example']).status, 0);
    const dbUrlBlocked = spawnSync('bash', [SECRET_SCANNER], { cwd: dir, env, encoding: 'utf8' });
    assert.equal(dbUrlBlocked.status, 1);
    assert.equal(dbUrlBlocked.stderr.includes('S3cr3tProdPass99'), false);

    fs.writeFileSync(path.join(dir, '.env.example'), 'DB_PASSWORD=RealProdPassword123\n');
    assert.equal(git(['add', '.env.example']).status, 0);
    const dbPassBlocked = spawnSync('bash', [SECRET_SCANNER], { cwd: dir, env, encoding: 'utf8' });
    assert.equal(dbPassBlocked.status, 1);
    assert.equal(dbPassBlocked.stderr.includes('RealProdPassword123'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('check_staged_token_limits blocks >30,000-byte authored blobs (including from subdirectories), warns >20,000, and skips lockfiles/generated graphs', () => {
  const { dir, env, git } = initTempRepo();
  try {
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

    // Staging the > 30,000-byte authored file blocks from both repo root and a subdirectory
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
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('pre-push clears repository-local Git environment before the mirrored CI classes', () => {
  const hook = fs.readFileSync(PREPUSH, 'utf8');
  const clearGitEnv = hook.indexOf('unset $(git rev-parse --local-env-vars)');
  const prepush = hook.indexOf('node scripts/prepush.mjs');

  assert.ok(clearGitEnv >= 0, 'pre-push clears Git hook-local env before checks');
  assert.ok(prepush > clearGitEnv, 'prepush.mjs runs only after Git env isolation');
});

test('pre-push runs CI lint once through the fail-closed prepush gate', () => {
  const hook = fs.readFileSync(path.join(ROOT, '.husky/pre-push'), 'utf8');
  const gate = fs.readFileSync(path.join(ROOT, 'scripts/prepush.mjs'), 'utf8');
  assert.match(hook, /^node scripts\/prepush\.mjs$/m);
  assert.match(gate, /cls: 'quality\/lint', cmd: \['npm', 'run', '--silent', 'lint'\]/);
  assert.doesNotMatch(hook, /^npm run lint$/m, 'avoid running the same lint gate twice');
  assert.equal(hook.includes('npm test'), false);
  assert.equal(hook.includes('npm run typecheck'), false);
});
