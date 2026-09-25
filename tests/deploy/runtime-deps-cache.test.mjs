import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const helper = path.join(root, 'scripts/runtime-deps.sh');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-cache-boundary-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const prefix = path.join(dir, 'release');
  const home = path.join(dir, 'home');
  const runnerTemp = path.join(dir, 'runner-temp');
  for (const p of [prefix, home, runnerTemp]) fs.mkdirSync(p);
  for (const f of ['package.json', 'package-lock.json']) {
    fs.copyFileSync(path.join(root, f), path.join(prefix, f));
  }
  const env = { ...process.env, HOME: home, XDG_CACHE_HOME: '',
    GITHUB_ACTIONS: '', RUNNER_TEMP: runnerTemp, COMMANDER_RUNTIME_DEPS_CACHE: '' };
  return { dir, prefix, home, runnerTemp, env };
}

function install(prefix, env) {
  const script = [
    'set -euo pipefail',
    `source ${JSON.stringify(helper)}`,
    'commander_npm_ci() { mkdir -p "$1/node_modules"; printf clean > "$1/node_modules/sentinel"; }',
    `commander_install_production_deps ${JSON.stringify(prefix)}`,
  ].join('\n');
  return spawnSync('bash', ['-c', script], { cwd: root, env, encoding: 'utf8' });
}

test('CI cache is job-scoped and does not reuse a developer cache', (t) => {
  const { prefix, home, runnerTemp, env } = fixture(t);
  const first = install(prefix, env);
  assert.equal(first.status, 0, first.stderr);
  const userRoot = path.join(home, '.cache/chefgroep-commander/runtime-deps');
  const keys = fs.readdirSync(userRoot).filter((name) => /^[a-f0-9]{64}$/.test(name));
  assert.equal(keys.length, 1);
  const cached = path.join(userRoot, keys[0], 'node_modules/sentinel');
  fs.writeFileSync(cached, 'poisoned');
  fs.rmSync(path.join(prefix, 'node_modules'), { recursive: true });
  const second = install(prefix, { ...env, GITHUB_ACTIONS: 'true' });
  assert.equal(second.status, 0, second.stderr);
  assert.equal(fs.readFileSync(path.join(prefix, 'node_modules/sentinel'), 'utf8'), 'clean');
  assert.equal(fs.readFileSync(cached, 'utf8'), 'poisoned');
  assert.ok(fs.statSync(path.join(runnerTemp, 'commander-runtime-deps')).isDirectory());
});

test('CI refuses a shared override or missing RUNNER_TEMP', (t) => {
  const { dir, prefix, env } = fixture(t);
  const shared = install(prefix, { ...env, GITHUB_ACTIONS: 'true',
    COMMANDER_RUNTIME_DEPS_CACHE: path.join(dir, 'shared-cache') });
  assert.equal(shared.status, 2, shared.stderr);
  assert.match(shared.stderr, /job-scoped cache/);
  const missing = install(prefix, { ...env, GITHUB_ACTIONS: 'true', RUNNER_TEMP: '' });
  assert.equal(missing.status, 2, missing.stderr);
  assert.match(missing.stderr, /RUNNER_TEMP/);
});


test('CI refuses a symlinked job cache directory', (t) => {
  const { dir, prefix, runnerTemp, env } = fixture(t);
  const shared = path.join(dir, 'shared');
  fs.mkdirSync(shared);
  fs.symlinkSync(shared, path.join(runnerTemp, 'commander-runtime-deps'), 'dir');
  const result = install(prefix, { ...env, GITHUB_ACTIONS: 'true' });
  assert.equal(result.status, 2, result.stderr);
  assert.match(result.stderr, /symlinked runtime dependency cache/);
});
