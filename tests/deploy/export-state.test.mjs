import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const ROOT = path.resolve('.');
const EXPORT_SCRIPT = path.join(ROOT, 'deploy/linux/export-state.sh');

// Basenames the installer and runtime actually write under the XDG roots.
// The default export claims includes_secrets:false, so every one of these
// must be filtered out of the bundle; none matched the previous
// *token*/*secret*/*.key/*.pem basename filter.
const SECRET_FILES = [
  'env',
  'env.backup',
  '.env',
  '.env.1234.1700000000.tmp',
  'secrets/openai-tunnel-id',
  'secrets/openai-tunnel-api-key',
  'secrets/commander-gateway-bearer',
  'gateway-mcp-token',
  'private.pem',
];

const KEEP_FILES = [
  'ingress-openai.json',
  'policy.json',
];

const STATE_SECRET_FILES = [
  'session-bearer',
];

const STATE_KEEP_FILES = [
  'jobs/job-1.json',
];

function makeFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-export-state-'));
  const home = path.join(root, 'home');
  const configHome = path.join(root, 'xdg-config');
  const stateHome = path.join(root, 'xdg-state');
  const installRoot = path.join(root, 'install');
  const configRoot = path.join(configHome, 'chefgroep-commander');
  const stateRoot = path.join(stateHome, 'chefgroep-commander');
  for (const file of [...SECRET_FILES, ...KEEP_FILES]) {
    const target = path.join(configRoot, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, `fixture ${file}\n`, { mode: 0o600 });
  }
  fs.writeFileSync(
    path.join(configRoot, 'env'),
    'COMMANDER_DEVICE_ID=device-fixture-01\nCOMMANDER_MCP_TOKEN=fixture-token\n',
    { mode: 0o600 }
  );
  for (const file of [...STATE_SECRET_FILES, ...STATE_KEEP_FILES]) {
    const target = path.join(stateRoot, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, `fixture ${file}\n`, { mode: 0o600 });
  }
  return { root, home, configHome, stateHome, installRoot };
}

function run(fixture, extraArgs = [], extraEnv = {}) {
  const { XDG_CONFIG_HOME, XDG_STATE_HOME, COMMANDER_INSTALL_ROOT, ...cleanEnv } = process.env;
  const output = path.join(fixture.root, `state-${extraArgs.length}-${Math.random().toString(36).slice(2)}.tar.gz`);
  const result = spawnSync(
    'bash',
    [EXPORT_SCRIPT, `--output=${output}`, '--mode=full', '--allow-running', ...extraArgs],
    {
      cwd: ROOT,
      encoding: 'utf8',
      env: {
        ...cleanEnv,
        HOME: fixture.home,
        XDG_CONFIG_HOME: fixture.configHome,
        XDG_STATE_HOME: fixture.stateHome,
        COMMANDER_INSTALL_ROOT: fixture.installRoot,
        ...extraEnv,
      },
    }
  );
  return { result, output };
}

function bundleEntries(bundle) {
  const list = spawnSync('tar', ['-tzf', bundle], { encoding: 'utf8' });
  assert.equal(list.status, 0, list.stderr);
  return list.stdout.split('\n').filter(Boolean);
}

function bundleMember(bundle, member) {
  const extracted = spawnSync('tar', ['-xOzf', bundle, member], { encoding: 'utf8' });
  assert.equal(extracted.status, 0, extracted.stderr);
  return extracted.stdout;
}

test('default export excludes every secret-carrying name while claiming includes_secrets:false', (t) => {
  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture.root, { recursive: true, force: true }));

  const { result, output } = run(fixture);
  assert.equal(result.status, 0, result.stderr);

  const entries = bundleEntries(output);
  for (const file of SECRET_FILES) {
    assert.equal(
      entries.includes(`./config/${file}`),
      false,
      `secret file leaked into bundle: config/${file}`
    );
  }
  for (const file of STATE_SECRET_FILES) {
    assert.equal(
      entries.includes(`./state/${file}`),
      false,
      `secret file leaked into bundle: state/${file}`
    );
  }
  assert.equal(entries.some((entry) => entry.includes('/secrets/')), false, 'secrets/ tree leaked');
  for (const file of KEEP_FILES) {
    assert.equal(entries.includes(`./config/${file}`), true, `non-secret config missing: ${file}`);
  }
  for (const file of STATE_KEEP_FILES) {
    assert.equal(entries.includes(`./state/${file}`), true, `non-secret state missing: ${file}`);
  }

  const manifest = JSON.parse(bundleMember(output, './state-manifest.json'));
  assert.equal(manifest.includes_secrets, false);
  // The device id still comes from the live env file, not the excluded copy.
  assert.equal(manifest.source_device_id, 'device-fixture-01');
});

test('--include-secrets retains the secret files and flips the manifest claim', (t) => {
  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture.root, { recursive: true, force: true }));

  const { result, output } = run(fixture, ['--include-secrets']);
  assert.equal(result.status, 0, result.stderr);

  const entries = bundleEntries(output);
  for (const file of ['env', 'secrets/openai-tunnel-id', 'secrets/openai-tunnel-api-key', 'secrets/commander-gateway-bearer']) {
    assert.equal(entries.includes(`./config/${file}`), true, `expected secret retained: ${file}`);
  }
  const manifest = JSON.parse(bundleMember(output, './state-manifest.json'));
  assert.equal(manifest.includes_secrets, true);
});

test('a TMPDIR path containing secrets keeps the bundle intact', (t) => {
  const fixture = makeFixture();
  t.after(() => fs.rmSync(fixture.root, { recursive: true, force: true }));
  // The staging directory lives under TMPDIR, so a filter matching any
  // */secrets/* path also matches the stage itself and deletes every file.
  const tmp = path.join(fixture.root, 'var', 'secrets', 'tmp');
  fs.mkdirSync(tmp, { recursive: true });

  const { result, output } = run(fixture, [], { TMPDIR: tmp });
  assert.equal(result.status, 0, result.stderr);

  const entries = bundleEntries(output);
  for (const file of KEEP_FILES) {
    assert.equal(entries.includes(`./config/${file}`), true, `non-secret config missing: ${file}`);
  }
  for (const file of STATE_KEEP_FILES) {
    assert.equal(entries.includes(`./state/${file}`), true, `non-secret state missing: ${file}`);
  }
});
