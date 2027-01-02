import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function normalizeList(list) {
  return [...(list ?? [])]
    .map((item) => item.replace(/\\/g, '/').replace(/^\.\//, ''))
    .sort();
}

function activeShellLines(content) {
  return content
    .split(/\r?\n/)
    .filter((line) => line.trim() && !line.trim().startsWith('#'))
    .join('\n');
}

test('.staged-gates.json and .githooks/repo.json declare identical secret and token-limit exclusions', () => {
  const stagedGates = JSON.parse(readFileSync(path.join(root, '.staged-gates.json'), 'utf8'));
  const repoConfig = JSON.parse(readFileSync(path.join(root, '.githooks/repo.json'), 'utf8'));

  assert.equal(stagedGates.tokenLimits.warnBytes, 20000);
  assert.equal(stagedGates.tokenLimits.blockBytes, 30000);

  const stagedTokenExcludes = normalizeList([
    ...(stagedGates.tokenLimits.excludeFiles ?? []),
    ...(stagedGates.tokenLimits.excludePrefixes ?? []),
  ]);
  const hookTokenExcludes = normalizeList(repoConfig.token_limit_exclude);
  assert.deepEqual(
    stagedTokenExcludes,
    hookTokenExcludes,
    '.staged-gates.json tokenLimits exclusions must match .githooks/repo.json token_limit_exclude'
  );

  const stagedSecretExcludes = normalizeList([
    ...(stagedGates.secrets.excludeFiles ?? []),
    ...(stagedGates.secrets.excludePrefixes ?? []),
  ]);
  const hookSecretExcludes = normalizeList(repoConfig.secret_scan_exclude);
  assert.deepEqual(
    stagedSecretExcludes,
    hookSecretExcludes,
    '.staged-gates.json secrets exclusions must match .githooks/repo.json secret_scan_exclude'
  );
});

test('.githooks/pre-commit.local.sh avoids duplicate staged scanners while passing verify-hooks', (t) => {
  const localHook = readFileSync(path.join(root, '.githooks/pre-commit.local.sh'), 'utf8');
  const activeLines = activeShellLines(localHook);

  assert.doesNotMatch(
    activeLines,
    /chefgroep-staged-gates(?:\.mjs)?["']?\s+staged\b/,
    '.githooks/pre-commit.local.sh must not duplicate staged-gates checks already run by .githooks/pre-commit'
  );
  assert.doesNotMatch(
    activeLines,
    /scripts\/ci\/check-staged-secrets\.mjs/,
    '.githooks/pre-commit.local.sh must not duplicate staged secret scanning already run by .githooks/pre-commit'
  );
  assert.match(
    activeLines,
    /chefgroep-staged-gates(?:\.mjs)?["']?\s+verify-hooks\b/,
    '.githooks/pre-commit.local.sh must invoke chefgroep-staged-gates verify-hooks'
  );

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'commander-staged-gates-'));
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }));
  const tarball = path.join(root, 'tools/staged-gates/groeponline-staged-gates-1.2.0.tgz');
  execFileSync('tar', ['-xzf', tarball, '-C', tmpDir], { cwd: root });

  const cli = path.join(tmpDir, 'package/bin/chefgroep-staged-gates.mjs');
  const verifyHooks = spawnSync(process.execPath, [cli, 'verify-hooks'], {
    cwd: root,
    encoding: 'utf8',
  });
  assert.equal(
    verifyHooks.status,
    0,
    `chefgroep-staged-gates verify-hooks failed:\n${verifyHooks.stdout}\n${verifyHooks.stderr}`
  );
});

test('scripts/scan-staged-secrets.sh fallback rejects generic secret assignments and credentialed URLs without gitleaks', (t) => {
  const scanner = path.join(root, 'scripts/scan-staged-secrets.sh');
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'commander-scan-fallback-'));
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }));

  const repo = path.join(tmpDir, 'repo');
  mkdirSync(repo);
  execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: repo });
  execFileSync('git', ['config', 'maintenance.auto', 'false'], { cwd: repo });
  execFileSync('git', ['config', 'gc.auto', '0'], { cwd: repo });

  const shim = path.join(tmpDir, 'bin');
  mkdirSync(shim);
  for (const tool of ['bash', 'git', 'awk', 'grep', 'sed']) {
    const found = execFileSync('which', [tool], { encoding: 'utf8' }).trim();
    symlinkSync(found, path.join(shim, tool));
  }
  const env = { ...process.env, PATH: shim };

  function runScan(rel, content) {
    const target = path.join(repo, rel);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, content, 'utf8');
    execFileSync('git', ['add', '--', rel], { cwd: repo, env });
    const res = spawnSync('bash', [scanner], { cwd: repo, env, encoding: 'utf8' });
    spawnSync('git', ['rm', '--cached', '-q', '--', rel], { cwd: repo, env });
    rmSync(target, { force: true });
    return res;
  }

  const pwVal = ['abcdefgh', 'ijklmnop'].join('');
  const skVal = ['v9X2mQ7k', 'L4pR8wZ1nB6tY3cH'].join('');
  const urlPw = ['secret', 'pass'].join('');
  const realPrefixed = ['your-real-', 'pass-2024abc'].join('');
  const slashPw = ['pa/ss', '1234'].join('');
  const akiaTok = ['AKIA', '0123456789ABCDEF'].join('');
  const skTok = ['sk-', '0123456789abcdefghij'].join('');
  const skLiveTok = ['sk_live_', '0123456789abcdef'].join('');

  const blockedCases = [
    ['config/app.env.template', `API_PASSWORD=${pwVal}\n`, pwVal],
    ['config/app.env.template', `API_TOKEN=${pwVal}\n`, pwVal],
    ['config/app.env.template', `api_password=${pwVal}\n`, pwVal],
    ['config/app.env.template', `db_password=${pwVal}\n`, pwVal],
    ['config/app.env.template', `export secret_key="${skVal}"\n`, skVal],
    ['config/app.env.template', `Api_Token='${skVal}'\n`, skVal],
    ['config/app.env.template', `SECRET_KEY=${skVal}\n`, skVal],
    ['config/app.env.template', `ACCESS_TOKEN="${skVal}"\n`, skVal],
    ['config/app.env.template', `DB_PASSWORD=${realPrefixed}\n`, '2024abc'],
    ['src/client.txt', `https://user:${urlPw}@example.com/api\n`, urlPw],
    ['src/db.txt', `postgres://app:${slashPw}@db.prod.example.com/app\n`, slashPw],
    ['src/mongo.txt', `mongodb+srv://user:${urlPw}@cluster0.example.net/db\n`, urlPw],
    ['src/spoof.txt', `https://user:${urlPw}@localhost.evil.example/db\n`, urlPw],
    ['src/non_test.txt', `API_PASSWORD=${pwVal} # allowlist secret:${pwVal}\n`, pwVal],
    ['tests/boundary_sep.test.txt', `${akiaTok} ${skTok} # allowlist secret:${akiaTok}\n`, skTok],
  ];
  for (const [rel, content, secretFrag] of blockedCases) {
    const res = runScan(rel, content);
    assert.equal(res.status, 1, `expected block for ${rel}: ${res.stdout}${res.stderr}`);
    assert.match(res.stderr, new RegExp(`${rel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:1`));
    assert.equal(res.stderr.includes(secretFrag), false, 'must not echo secret value');
    assert.equal(res.stdout.includes(secretFrag), false, 'must not echo secret value');
  }

  const allowedCases = [
    ['config/app.env.template', 'API_SECRET_KEY=example_placeholder_value_here\n'],
    ['config/app.env.template', 'api_secret_key=example_placeholder_value_here\n'],
    ['config/app.env.template', 'API_SECRET_KEY=${MY_SECRET_FROM_ENV}\n'],
    ['config/app.env.template', 'API_SECRET_KEY=<placeholder-secret>\n'],
    ['config/app.env.template', 'API_SECRET_KEY=xxxxxxxxxxxxxxxx\n'],
    ['config/app.env.template', 'MAX_TOKENS=gpt-4-turbo-preview-long-name\n'],
    ['config/app.env.template', 'TOKENIZER_MODEL=gpt-4-turbo-preview-long-name\n'],
    ['src/local.txt', 'postgres://user:pass@localhost:5432/db\n'],
    ['src/local_ip.txt', 'postgres://dev:localpassword123@127.0.0.1:5432/dev\n'],
    ['src/local_v6.txt', 'redis://default:localpassword123@[::1]:6379/0\n'],
    ['src/doc.txt', 'https://user:<password>@example.com/api\n'],
    ['tests/fixture.test.txt', `API_PASSWORD=${pwVal} # allowlist secret:${pwVal}\n`],
    ['tests/fixture_lower.test.txt', `api_password=${pwVal} # allowlist secret:${pwVal}\n`],
    ['tests/url.test.txt', `https://user:${urlPw}@example.com/api # gitleaks:allow:${urlPw}\n`],
    ['tests/boundary_adj.test.txt', `${akiaTok}${skTok} # allowlist secret:${akiaTok}\n`],
    ['tests/boundary_live.test.txt', `${akiaTok}${skLiveTok} # allowlist secret:${akiaTok}\n`],
  ];
  for (const [rel, content] of allowedCases) {
    const res = runScan(rel, content);
    assert.equal(res.status, 0, `expected allow for ${rel}: ${res.stdout}${res.stderr}`);
  }
});
