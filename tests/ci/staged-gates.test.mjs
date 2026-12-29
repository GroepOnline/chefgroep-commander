import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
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
  const tarball = path.join(root, 'tools/staged-gates/groeponline-staged-gates-1.0.0.tgz');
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
