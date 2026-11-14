import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { buildTest } from '../helpers.mjs';
import { ALL_INACTIVE_SERVICE_SCOPE_FIXTURE } from './fixtures/installer-artifact.mjs';

const root = process.cwd();
const scripts = [
  'scripts/build-release-artifact.sh',
  'scripts/build-runtime-from-source.sh',
  'scripts/build-native-release-artifact.sh',
  'deploy/linux/install-artifact.sh',
  'deploy/linux/rollback.sh',
  'deploy/linux/export-state.sh',
  'deploy/linux/import-state.sh',
];
function run(command, args, env = {}) {
  return spawnSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      COMMANDER_SERVICE_SCOPE_FIXTURE: ALL_INACTIVE_SERVICE_SCOPE_FIXTURE,
      ...env,
    },
  });
}

test('migration shell entrypoints parse with bash', () => {
  for (const script of scripts) {
    const result = run('bash', ['-n', script]);
    assert.equal(result.status, 0, `${script}: ${result.stderr}`);
  }
  const sourceBuilder = fs.readFileSync('scripts/build-runtime-from-source.sh', 'utf8');
  const releaseBuilder = fs.readFileSync('scripts/build-release-artifact.sh', 'utf8');
  const deps = fs.readFileSync('scripts/runtime-deps.sh', 'utf8');
  assert.match(sourceBuilder, /cp -a "\$SOURCE_DIR\/\$path" "\$STAGE\/release\/\$path"/);
  assert.match(sourceBuilder, /commander_install_production_deps "\$STAGE\/release"/);
  assert.match(releaseBuilder, /commander_install_production_deps "\$STAGE\/release"/);
  assert.match(
    deps,
    /npm ci --prefix "\$prefix" --omit=dev --ignore-scripts --bin-links=false --no-audit --no-fund --userconfig "\$userconfig"/
  );
  assert.match(deps, /COMMANDER_RUNTIME_DEPS_CACHE:-/);
});

test('artifact installer requires checksum and explicit activation', () => {
  const source = fs.readFileSync('deploy/linux/install-artifact.sh', 'utf8');
  assert.match(source, /artifact sha256 mismatch/);
  assert.match(source, /APPLY=0; ACTIVATE=0/);
  assert.match(source, /--start\/--restart requires --activate/);
  assert.match(source, /vendor_desktop_commander=untouched/);
  assert.doesNotMatch(source, /desktop-commander.*(stop|restart|disable|uninstall)/i);
});

test('state import defaults to replacement identity and strips cloned ids', () => {
  const source = fs.readFileSync('deploy/linux/import-state.sh', 'utf8');
  assert.match(source, /MODE="replacement-device"/);
  assert.match(source, /COMMANDER_DEVICE_ID=/);
  assert.match(source, /COMMANDER_SESSION_ID=/);
  assert.match(source, /same-device/);
});

buildTest('source-tree builder reproduces the git builder byte-for-byte', () => {
  const sha = run('git', ['rev-parse', 'HEAD']).stdout.trim();
  const tree = run('git', ['rev-parse', `${sha}^{tree}`]).stdout.trim();
  const epoch = run('git', ['show', '-s', '--format=%ct', sha]).stdout.trim();
  const source = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-source-'));
  const a = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-git-a-'));
  const b = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-source-b-'));
  try {
    let result = spawnSync(
      'bash',
      ['-lc', `git archive ${sha} | tar -x -C ${JSON.stringify(source)}`],
      { cwd: root, encoding: 'utf8' }
    );
    assert.equal(result.status, 0, result.stderr);
    result = run('bash', ['scripts/build-release-artifact.sh', sha, a], {
      COMMANDER_RUNTIME_DEPS_CACHE: '0',
    });
    assert.equal(result.status, 0, result.stderr);
    result = run('bash', ['scripts/build-runtime-from-source.sh', source, sha, tree, epoch, b], {
      COMMANDER_RUNTIME_DEPS_CACHE: '0',
    });
    assert.equal(result.status, 0, result.stderr);
    const artifactA = fs.readdirSync(a).find((name) => name.endsWith('.tar.gz'));
    const artifactB = fs.readdirSync(b).find((name) => name.endsWith('.tar.gz'));
    assert.deepEqual(
      fs.readFileSync(path.join(a, artifactA)),
      fs.readFileSync(path.join(b, artifactB))
    );
  } finally {
    fs.rmSync(source, { recursive: true, force: true });
    fs.rmSync(a, { recursive: true, force: true });
    fs.rmSync(b, { recursive: true, force: true });
  }
});

buildTest('runtime artifact is reproducible and tamper-evident', () => {
  const sha = run('git', ['rev-parse', 'HEAD']).stdout.trim();
  const a = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-art-a-'));
  const b = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-art-b-'));
  const cached = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-art-cache-'));
  const fresh = { COMMANDER_RUNTIME_DEPS_CACHE: '0' };
  try {
    let result = run('bash', ['scripts/build-release-artifact.sh', sha, a], fresh);
    assert.equal(result.status, 0, result.stderr);
    result = run('bash', ['scripts/build-release-artifact.sh', sha, b], fresh);
    assert.equal(result.status, 0, result.stderr);
    result = run('bash', ['scripts/build-release-artifact.sh', sha, cached]);
    assert.equal(result.status, 0, result.stderr);
    const artifactA = fs.readdirSync(a).find((name) => name.endsWith('.tar.gz'));
    const artifactB = fs.readdirSync(b).find((name) => name.endsWith('.tar.gz'));
    const artifactCached = fs.readdirSync(cached).find((name) => name.endsWith('.tar.gz'));
    const hashA = fs.readFileSync(path.join(a, `${artifactA}.sha256`), 'utf8').split(/\s+/)[0];
    const hashB = fs.readFileSync(path.join(b, `${artifactB}.sha256`), 'utf8').split(/\s+/)[0];
    const hashCached = fs
      .readFileSync(path.join(cached, `${artifactCached}.sha256`), 'utf8')
      .split(/\s+/)[0];
    assert.equal(hashA, hashB);
    assert.deepEqual(
      fs.readFileSync(path.join(a, artifactA)),
      fs.readFileSync(path.join(b, artifactB))
    );
    assert.equal(hashCached, hashA);
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-install-'));
    result = run(
      'bash',
      [
        'deploy/linux/install-artifact.sh',
        `--artifact=${path.join(a, artifactA)}`,
        `--sha256=${hashA}`,
        `--expected-sha=${sha}`,
      ],
      {
        HOME: home,
        XDG_CONFIG_HOME: path.join(home, '.config'),
        COMMANDER_INSTALL_ROOT: path.join(home, 'install'),
      }
    );
    assert.equal(result.status, 0, result.stderr);
    fs.appendFileSync(path.join(a, artifactA), 'tamper');
    result = run(
      'bash',
      [
        'deploy/linux/install-artifact.sh',
        `--artifact=${path.join(a, artifactA)}`,
        `--sha256=${hashA}`,
      ],
      { HOME: home }
    );
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /sha256 mismatch/);
  } finally {
    fs.rmSync(a, { recursive: true, force: true });
    fs.rmSync(b, { recursive: true, force: true });
    fs.rmSync(cached, { recursive: true, force: true });
  }
});
