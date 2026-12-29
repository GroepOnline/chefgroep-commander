import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TOKEN_SCRIPT = path.join(ROOT, 'scripts/check_staged_token_limits.py');

function initRepo(dir) {
  const git = (...args) =>
    execFileSync('git', args, {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' },
    });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'Test');
  git('config', 'maintenance.auto', 'false');
  git('config', 'gc.auto', '0');
  return git;
}

function runTokenGate(cwd, args = []) {
  return spawnSync('python3', [TOKEN_SCRIPT, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null' },
  });
}

test('check_staged_token_limits.py enforces legacy caps, blocks +1 byte growth, and blocks new >30KB files', (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-legacy-caps-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const git = initRepo(repo);

  const legacyPath = 'packages/core/legacy.mjs';
  const legacyCap = 35_000;
  fs.mkdirSync(path.join(repo, '.githooks'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'packages/core'), { recursive: true });
  fs.writeFileSync(
    path.join(repo, '.githooks/repo.json'),
    JSON.stringify({
      token_limit_exclude: [],
      token_limit_legacy_caps: { [legacyPath]: legacyCap },
    }),
    'utf8'
  );
  fs.writeFileSync(path.join(repo, legacyPath), 'a'.repeat(legacyCap), 'utf8');
  git('add', '.githooks/repo.json', legacyPath);
  git('commit', '-q', '-m', 'init');

  // 1. Non-growing edit (same byte size) passes in staged mode.
  fs.writeFileSync(path.join(repo, legacyPath), `b${'a'.repeat(legacyCap - 1)}`, 'utf8');
  git('add', legacyPath);
  const flatRes = runTokenGate(repo);
  assert.equal(flatRes.status, 0, `expected non-growing edit to pass: ${flatRes.stderr}`);
  assert.match(flatRes.stderr, /WARN:.*within legacy cap 35000 bytes/);

  // 2. Shrinking edit also passes.
  fs.writeFileSync(path.join(repo, legacyPath), 'a'.repeat(legacyCap - 10), 'utf8');
  git('add', legacyPath);
  const shrinkRes = runTokenGate(repo);
  assert.equal(shrinkRes.status, 0, `expected shrinking edit to pass: ${shrinkRes.stderr}`);

  // 3. Growing by 1 byte fails in staged mode.
  fs.writeFileSync(path.join(repo, legacyPath), 'a'.repeat(legacyCap + 1), 'utf8');
  git('add', legacyPath);
  const growRes = runTokenGate(repo);
  assert.equal(growRes.status, 1, `expected +1 byte growth to fail: ${growRes.stderr}`);
  assert.match(growRes.stderr, /BLOCK:.*exceeds legacy cap 35000 bytes \(\+1 bytes/);

  // 4. Staging a raised cap in .githooks/repo.json cannot bypass HEAD cap.
  fs.writeFileSync(
    path.join(repo, '.githooks/repo.json'),
    JSON.stringify({
      token_limit_exclude: [],
      token_limit_legacy_caps: { [legacyPath]: legacyCap + 1000 },
    }),
    'utf8'
  );
  git('add', '.githooks/repo.json');
  const bypassRes = runTokenGate(repo);
  assert.equal(bypassRes.status, 1, `staged repo.json must not raise cap: ${bypassRes.stderr}`);

  // 5. New non-legacy file over 30,000 bytes fails.
  git('checkout', '--', '.githooks/repo.json', legacyPath);
  git('reset', '-q', 'HEAD');
  fs.writeFileSync(path.join(repo, 'packages/core/new-big.mjs'), 'x'.repeat(30_001), 'utf8');
  git('add', 'packages/core/new-big.mjs');
  const newBigRes = runTokenGate(repo);
  assert.equal(newBigRes.status, 1, `expected new >30KB file to fail: ${newBigRes.stderr}`);
  assert.match(newBigRes.stderr, /BLOCK: 'packages\/core\/new-big\.mjs'/);
});

test('check_staged_token_limits.py --tracked enforces caps across all tracked blobs and rejects unknown flags', (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-tracked-caps-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const git = initRepo(repo);

  const legacyPath = 'packages/core/legacy.mjs';
  const legacyCap = 32_000;
  fs.mkdirSync(path.join(repo, '.githooks'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'packages/core'), { recursive: true });
  fs.writeFileSync(
    path.join(repo, '.githooks/repo.json'),
    JSON.stringify({
      token_limit_exclude: [],
      token_limit_legacy_caps: { [legacyPath]: legacyCap },
    }),
    'utf8'
  );
  fs.writeFileSync(path.join(repo, legacyPath), 'a'.repeat(legacyCap), 'utf8');
  fs.writeFileSync(path.join(repo, 'packages/core/small.mjs'), 'export const ok = 1;\n', 'utf8');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');

  // Clean repo passes --tracked.
  const okRes = runTokenGate(repo, ['--tracked']);
  assert.equal(okRes.status, 0, `expected --tracked to pass: ${okRes.stderr}`);

  // +1 byte growth on legacy file fails --tracked.
  fs.writeFileSync(path.join(repo, legacyPath), 'a'.repeat(legacyCap + 1), 'utf8');
  git('add', legacyPath);
  const growRes = runTokenGate(repo, ['--tracked']);
  assert.equal(growRes.status, 1, `expected --tracked to reject +1 byte growth: ${growRes.stderr}`);
  assert.match(growRes.stderr, /BLOCK:.*tracked 32001 bytes exceeds legacy cap 32000 bytes/);

  // New >30KB file fails --tracked.
  git('checkout', '--', legacyPath);
  git('reset', '-q', 'HEAD');
  fs.writeFileSync(path.join(repo, 'packages/core/oversize.mjs'), 'y'.repeat(30_001), 'utf8');
  git('add', 'packages/core/oversize.mjs');
  const newRes = runTokenGate(repo, ['--tracked']);
  assert.equal(newRes.status, 1, `expected --tracked to reject new >30KB file: ${newRes.stderr}`);
  assert.match(newRes.stderr, /BLOCK: 'packages\/core\/oversize\.mjs': tracked 30001 bytes/);

  // Unknown flag fails closed with exit 2.
  const badFlag = runTokenGate(repo, ['--skip']);
  assert.equal(badFlag.status, 2);
});

test('repo.json and .staged-gates.json keep exclusions and 25 legacy caps aligned', () => {
  const repoCfg = JSON.parse(fs.readFileSync(path.join(ROOT, '.githooks/repo.json'), 'utf8'));
  const stagedCfg = JSON.parse(fs.readFileSync(path.join(ROOT, '.staged-gates.json'), 'utf8'));

  assert.deepEqual(
    [...repoCfg.token_limit_exclude].sort(),
    [...stagedCfg.tokenLimits.excludeFiles].sort(),
    'token_limit_exclude and .staged-gates.json excludeFiles must match'
  );
  assert.deepEqual(
    repoCfg.token_limit_legacy_caps,
    stagedCfg.tokenLimits.legacyCaps,
    'token_limit_legacy_caps and .staged-gates.json legacyCaps must match'
  );

  const entries = Object.entries(repoCfg.token_limit_legacy_caps);
  assert.equal(entries.length, 25, 'expected exactly 25 legacy byte caps');
  for (const [relPath, cap] of entries) {
    assert.equal(
      Number.isInteger(cap) && cap > 30_000,
      true,
      `${relPath} cap must be an int > 30000`
    );
    assert.equal(
      fs.existsSync(path.join(ROOT, relPath)),
      true,
      `legacy cap target missing: ${relPath}`
    );
  }
});

test('pre-commit runs staged whitespace and token-limit checks once and CI enforces --tracked parity', () => {
  const preCommit = fs.readFileSync(path.join(ROOT, '.githooks/pre-commit'), 'utf8');
  const localHook = fs.readFileSync(path.join(ROOT, '.githooks/pre-commit.local.sh'), 'utf8');
  const ciWorkflow = fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8');

  assert.match(localHook, /node scripts\/ci\/check-staged-secrets\.mjs/);
  assert.doesNotMatch(localHook, /chefgroep-staged-gates\.mjs/);
  assert.doesNotMatch(localHook, /groeponline-staged-gates/);
  assert.doesNotMatch(localHook, /git diff --cached --check/);
  assert.doesNotMatch(localHook, /check_staged_token_limits\.py/);

  assert.equal(preCommit.match(/git diff --cached --check/g)?.length, 1);
  assert.equal(preCommit.match(/check_staged_token_limits\.py/g)?.length, 1);

  assert.match(ciWorkflow, /python3 scripts\/check_staged_token_limits\.py --tracked/);
});

test('Devin blueprint and cloud-agent-install.sh match package.json and AGENTS.md', () => {
  const blueprint = fs.readFileSync(path.join(ROOT, '.devin/blueprint.yaml'), 'utf8');
  const install = fs.readFileSync(path.join(ROOT, 'scripts/cloud-agent-install.sh'), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

  assert.doesNotMatch(blueprint, /\bhusky\b/i, 'blueprint must not reference Husky');
  assert.doesNotMatch(blueprint, /\beslint\b/i, 'blueprint must not claim ESLint');
  assert.match(blueprint, /node --check/);
  assert.match(blueprint, /bash scripts\/install-hooks\.sh/);
  assert.match(blueprint, /npm ci --ignore-scripts --no-audit --no-fund/);
  assert.match(
    blueprint,
    /npm ci --prefix packages\/mcp-cloudflare --ignore-scripts --no-audit --no-fund/
  );
  assert.match(blueprint, /npm run prepare/);

  assert.match(pkg.scripts.lint, /^node --check /);
  assert.equal(pkg.scripts.prepare, 'bash scripts/install-hooks.sh');

  assert.doesNotMatch(install, /^npm ci$/m, 'cloud-agent-install.sh must not run bare npm ci');
  assert.match(install, /^npm ci --ignore-scripts --no-audit --no-fund$/m);
  assert.match(
    install,
    /^npm ci --prefix packages\/mcp-cloudflare --ignore-scripts --no-audit --no-fund$/m
  );
  assert.match(install, /^npm run prepare$/m);
});
