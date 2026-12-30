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

function runTokenGate(cwd, args = [], extraEnv = {}) {
  return spawnSync('python3', [TOKEN_SCRIPT, ...args], {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', BASE_SHA: '', CI: '', ...extraEnv },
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
  git('checkout', 'HEAD', '--', '.githooks/repo.json', legacyPath);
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
  git('checkout', 'HEAD', '--', legacyPath);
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

test('check_staged_token_limits.py --tracked blocks PRs from raising or adding legacy caps', (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-ratchet-caps-'));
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
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  const baseSha = git('rev-parse', 'HEAD').trim();

  // 1. PR commit that raises an existing legacy cap alongside growing the file must fail.
  fs.writeFileSync(
    path.join(repo, '.githooks/repo.json'),
    JSON.stringify({
      token_limit_exclude: [],
      token_limit_legacy_caps: { [legacyPath]: legacyCap + 500 },
    }),
    'utf8'
  );
  fs.writeFileSync(path.join(repo, legacyPath), 'a'.repeat(legacyCap + 500), 'utf8');
  git('add', '-A');
  git('commit', '-q', '-m', 'raise legacy cap and grow file');

  const raisedFlagRes = runTokenGate(repo, ['--tracked', '--base', baseSha]);
  assert.equal(raisedFlagRes.status, 1, `expected --tracked --base to block raised cap: ${raisedFlagRes.stderr}`);
  assert.match(raisedFlagRes.stderr, /BLOCK:.*legacy cap raised from 32000 to 32500 bytes/);
  assert.match(raisedFlagRes.stderr, /BLOCK:.*tracked 32500 bytes exceeds legacy cap 32000 bytes/);

  const raisedEnvRes = runTokenGate(repo, ['--tracked'], { BASE_SHA: baseSha });
  assert.equal(raisedEnvRes.status, 1, `expected BASE_SHA env to block raised cap: ${raisedEnvRes.stderr}`);
  assert.match(raisedEnvRes.stderr, /BLOCK:.*legacy cap raised from 32000 to 32500 bytes/);

  // 2. PR commit that adds a brand-new legacy cap for a new >30KB file must fail.
  git('reset', '-q', '--hard', baseSha);
  const newPath = 'packages/core/new-oversize.mjs';
  fs.writeFileSync(
    path.join(repo, '.githooks/repo.json'),
    JSON.stringify({
      token_limit_exclude: [],
      token_limit_legacy_caps: { [legacyPath]: legacyCap, [newPath]: 35_000 },
    }),
    'utf8'
  );
  fs.writeFileSync(path.join(repo, newPath), 'b'.repeat(35_000), 'utf8');
  git('add', '-A');
  git('commit', '-q', '-m', 'add new legacy cap');

  const addedCapRes = runTokenGate(repo, ['--tracked', '--base', baseSha]);
  assert.equal(addedCapRes.status, 1, `expected --tracked --base to block new legacy cap: ${addedCapRes.stderr}`);
  assert.match(addedCapRes.stderr, /BLOCK:.*legacy cap 35000 bytes added/);

  // 3. PR commit that shrinks a legacy cap and file must pass.
  git('reset', '-q', '--hard', baseSha);
  fs.writeFileSync(
    path.join(repo, '.githooks/repo.json'),
    JSON.stringify({
      token_limit_exclude: [],
      token_limit_legacy_caps: { [legacyPath]: legacyCap - 100 },
    }),
    'utf8'
  );
  fs.writeFileSync(path.join(repo, legacyPath), 'a'.repeat(legacyCap - 100), 'utf8');
  git('add', '-A');
  git('commit', '-q', '-m', 'shrink legacy cap');

  const shrinkRes = runTokenGate(repo, ['--tracked', '--base', baseSha]);
  assert.equal(shrinkRes.status, 0, `expected shrinking legacy cap to pass: ${shrinkRes.stderr}`);
});

test('check_staged_token_limits.py --tracked validates initial legacy cap adoption against base blob sizes', (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-initial-caps-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const git = initRepo(repo);

  const legacyPath = 'packages/core/existing-big.mjs';
  const baseSize = 33_000;
  fs.mkdirSync(path.join(repo, '.githooks'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'packages/core'), { recursive: true });
  fs.writeFileSync(
    path.join(repo, '.githooks/repo.json'),
    JSON.stringify({ token_limit_exclude: [] }),
    'utf8'
  );
  fs.writeFileSync(path.join(repo, legacyPath), 'a'.repeat(baseSize), 'utf8');
  git('add', '-A');
  git('commit', '-q', '-m', 'base without legacy caps');
  const baseSha = git('rev-parse', 'HEAD').trim();

  // Exact base blob size passes initial adoption.
  fs.writeFileSync(
    path.join(repo, '.githooks/repo.json'),
    JSON.stringify({
      token_limit_exclude: [],
      token_limit_legacy_caps: { [legacyPath]: baseSize },
    }),
    'utf8'
  );
  git('add', '.githooks/repo.json');
  git('commit', '-q', '-m', 'adopt exact legacy cap');
  const exactRes = runTokenGate(repo, ['--tracked', '--base', baseSha]);
  assert.equal(exactRes.status, 0, `expected exact initial cap to pass: ${exactRes.stderr}`);

  // Inflating cap above base blob size fails even during initial adoption.
  fs.writeFileSync(
    path.join(repo, '.githooks/repo.json'),
    JSON.stringify({
      token_limit_exclude: [],
      token_limit_legacy_caps: { [legacyPath]: baseSize + 10 },
    }),
    'utf8'
  );
  fs.writeFileSync(path.join(repo, legacyPath), 'a'.repeat(baseSize + 10), 'utf8');
  git('add', '-A');
  git('commit', '-q', '-m', 'inflate initial cap');
  const inflatedRes = runTokenGate(repo, ['--tracked', '--base', baseSha]);
  assert.equal(inflatedRes.status, 1, `expected inflated initial cap to fail: ${inflatedRes.stderr}`);
  assert.match(inflatedRes.stderr, /BLOCK:.*exceeds base .* blob size 33000 bytes/);
});

test('check_staged_token_limits.py enforces initial-adoption ratchet in staged mode when HEAD has no caps yet', (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-staged-initial-caps-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const git = initRepo(repo);

  const existingBig = 'packages/core/existing-big.mjs';
  const newBig = 'packages/core/new-big.mjs';
  const headSize = 33_000;
  fs.mkdirSync(path.join(repo, '.githooks'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'packages/core'), { recursive: true });

  // 1. Unborn HEAD: staging a legacy cap for a new >30KB file must be blocked.
  fs.writeFileSync(
    path.join(repo, '.githooks/repo.json'),
    JSON.stringify({ token_limit_exclude: [], token_limit_legacy_caps: { [newBig]: 35_000 } }),
    'utf8'
  );
  fs.writeFileSync(path.join(repo, newBig), 'x'.repeat(35_000), 'utf8');
  git('add', '-A');
  const unbornRes = runTokenGate(repo);
  assert.equal(unbornRes.status, 1, `expected unborn HEAD staged cap to fail: ${unbornRes.stderr}`);
  assert.match(unbornRes.stderr, /BLOCK:.*unborn HEAD/);

  // Reset and create an initial HEAD commit with no legacy caps yet and one pre-existing oversized file.
  git('rm', '--cached', '-q', '-r', '.');
  fs.unlinkSync(path.join(repo, newBig));
  fs.writeFileSync(
    path.join(repo, '.githooks/repo.json'),
    JSON.stringify({ token_limit_exclude: [] }),
    'utf8'
  );
  fs.writeFileSync(path.join(repo, existingBig), 'a'.repeat(headSize), 'utf8');
  git('add', '-A');
  git('commit', '-q', '-m', 'base without legacy caps');

  // 2. Staging a brand-new oversized file with a new legacy cap must be blocked.
  fs.writeFileSync(path.join(repo, newBig), 'b'.repeat(35_000), 'utf8');
  fs.writeFileSync(
    path.join(repo, '.githooks/repo.json'),
    JSON.stringify({ token_limit_exclude: [], token_limit_legacy_caps: { [newBig]: 35_000 } }),
    'utf8'
  );
  git('add', '.githooks/repo.json', newBig);
  const newCapRes = runTokenGate(repo);
  assert.equal(newCapRes.status, 1, `expected staged cap for new file to fail: ${newCapRes.stderr}`);
  assert.match(newCapRes.stderr, /BLOCK:.*absent in base/);

  // 3. Staging an inflated cap above HEAD's blob size must be blocked.
  git('reset', '-q', 'HEAD');
  fs.unlinkSync(path.join(repo, newBig));
  fs.writeFileSync(
    path.join(repo, '.githooks/repo.json'),
    JSON.stringify({
      token_limit_exclude: [],
      token_limit_legacy_caps: { [existingBig]: headSize + 50 },
    }),
    'utf8'
  );
  fs.writeFileSync(path.join(repo, existingBig), 'a'.repeat(headSize + 50), 'utf8');
  git('add', '.githooks/repo.json', existingBig);
  const inflatedStagedRes = runTokenGate(repo);
  assert.equal(
    inflatedStagedRes.status,
    1,
    `expected inflated staged initial cap to fail: ${inflatedStagedRes.stderr}`
  );
  assert.match(inflatedStagedRes.stderr, /BLOCK:.*exceeds base .* blob size 33000 bytes/);

  // 4. Legitimate initial adoption matching HEAD's blob size passes in staged mode.
  fs.writeFileSync(
    path.join(repo, '.githooks/repo.json'),
    JSON.stringify({
      token_limit_exclude: [],
      token_limit_legacy_caps: { [existingBig]: headSize },
    }),
    'utf8'
  );
  fs.writeFileSync(path.join(repo, existingBig), 'a'.repeat(headSize), 'utf8');
  git('add', '.githooks/repo.json', existingBig);
  const validInitialRes = runTokenGate(repo);
  assert.equal(
    validInitialRes.status,
    0,
    `expected valid initial adoption cap to pass: ${validInitialRes.stderr}`
  );
});

test('check_staged_token_limits.py --tracked warns locally and fails closed in CI when baseline is unavailable', (t) => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-unresolved-base-'));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const git = initRepo(repo);

  const legacyPath = 'packages/core/legacy.mjs';
  fs.mkdirSync(path.join(repo, '.githooks'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'packages/core'), { recursive: true });
  fs.writeFileSync(
    path.join(repo, '.githooks/repo.json'),
    JSON.stringify({ token_limit_exclude: [], token_limit_legacy_caps: { [legacyPath]: 32_000 } }),
    'utf8'
  );
  fs.writeFileSync(path.join(repo, legacyPath), 'a'.repeat(32_000), 'utf8');
  git('add', '-A');
  git('commit', '-q', '-m', 'init');

  // Local run without origin/main warns rather than silently skipping.
  const localRes = runTokenGate(repo, ['--tracked']);
  assert.equal(localRes.status, 0, `expected local --tracked to warn and pass: ${localRes.stderr}`);
  assert.match(
    localRes.stderr,
    /WARN: unable to resolve baseline \(origin\/main unavailable\); skipping legacy cap ratchet/
  );

  // CI run without origin/main or BASE_SHA fails closed.
  for (const ciVal of ['1', 'true', 'yes']) {
    const ciRes = runTokenGate(repo, ['--tracked'], { CI: ciVal });
    assert.equal(ciRes.status, 1, `expected CI=${ciVal} to fail closed: ${ciRes.stdout}`);
    assert.match(ciRes.stderr, /BLOCK: unable to resolve baseline/);
  }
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

  assert.match(localHook, /chefgroep-staged-gates\.mjs"\s+verify-hooks\b/);
  assert.doesNotMatch(localHook, /chefgroep-staged-gates(?:\.mjs)?["']?\s+staged\b/);
  assert.doesNotMatch(localHook, /scripts\/ci\/check-staged-secrets\.mjs/);
  assert.doesNotMatch(localHook, /git diff --cached --check/);
  assert.doesNotMatch(localHook, /check_staged_token_limits\.py/);

  assert.equal(preCommit.match(/git diff --cached --check/g)?.length, 1);
  assert.equal(preCommit.match(/check_staged_token_limits\.py/g)?.length, 1);

  assert.match(
    ciWorkflow,
    /Tracked token-limit gate[\s\S]*?BASE_SHA:[\s\S]*?python3 scripts\/check_staged_token_limits\.py --tracked/
  );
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
