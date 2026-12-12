import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { decideServiceScope } from '../../deploy/linux/service-scope.mjs';
import { writeInstallerArtifact } from './fixtures/installer-artifact.mjs';

const root = process.cwd();
const sha = 'b'.repeat(40);

function run(command, args, env = {}) {
  return spawnSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, COMMANDER_TEST_ISOLATED: '1', ...env },
  });
}

function systemFixture(overrides = {}) {
  return JSON.stringify({
    systemFragment: '/etc/systemd/system/chefgroep-commander.service',
    systemActive: 'active',
    systemEnabled: 'enabled',
    userActive: 'inactive',
    userEnabled: 'disabled',
    ...overrides,
  });
}

function sourceArtifact(dir) {
  return writeInstallerArtifact({ root, sha, dir });
}

function installHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-arm-home-'));
  const installRoot = path.join(home, '.local', 'share', 'chefgroep-commander');
  const current = path.join(installRoot, 'current');
  const config = path.join(home, '.config', 'chefgroep-commander');
  fs.mkdirSync(current, { recursive: true });
  fs.mkdirSync(config, { recursive: true });
  fs.writeFileSync(path.join(current, 'marker'), 'live-source-tree\n');
  const jobs = path.join(home, '.local', 'state', 'chefgroep-commander', 'jobs');
  fs.mkdirSync(jobs, { recursive: true });
  const envFile = path.join(config, 'env');
  const envBody = `COMMANDER_HOST=127.0.0.1\nCOMMANDER_PORT=18791\nCOMMANDER_DEVICE_ID=bc-scan-arm\nCOMMANDER_JOBS_DIR=${jobs}\n`;
  fs.writeFileSync(envFile, envBody, { mode: 0o600 });
  return { home, installRoot, current, config, envFile, envBody, jobs };
}

test('system scope blocks user-manager start and directory activation', () => {
  const decision = decideServiceScope({
    systemFragment: '/etc/systemd/system/chefgroep-commander.service',
    systemActive: 'active',
    systemEnabled: 'enabled',
    userActive: 'inactive',
    userEnabled: 'disabled',
    currentKind: 'directory',
  });
  assert.equal(decision.scope, 'system');
  assert.equal(decision.activateAllowed, false);
  assert.equal(decision.userStartAllowed, false);
  const conflict = decideServiceScope({
    systemFragment: '/etc/systemd/system/chefgroep-commander.service',
    userActive: 'active',
    userEnabled: 'enabled',
    currentKind: 'symlink',
  });
  assert.equal(conflict.scope, 'conflict');
  assert.equal(conflict.activateAllowed, false);
  assert.equal(conflict.userStartAllowed, false);
});

test('install-artifact refuses to activate or start over a system-unit directory current', () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-arm-art-'));
  const layout = installHome();
  try {
    const built = sourceArtifact(work);
    const common = {
      HOME: layout.home,
      XDG_CONFIG_HOME: path.join(layout.home, '.config'),
      COMMANDER_SERVICE_SCOPE_FIXTURE: systemFixture(),
    };
    let result = run('bash', [
      'deploy/linux/install-artifact.sh',
      `--artifact=${built.artifact}`,
      `--sha256=${built.hash}`,
      `--expected-sha=${sha}`,
      '--apply',
      '--activate',
    ], common);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /refusing activate: current_kind=directory scope=system/);
    assert.equal(fs.readFileSync(path.join(layout.current, 'marker'), 'utf8'), 'live-source-tree\n');
    assert.equal(fs.existsSync(path.join(layout.installRoot, 'releases')), false);
    assert.equal(fs.readFileSync(layout.envFile, 'utf8'), layout.envBody);

    result = run('bash', [
      'deploy/linux/install-artifact.sh',
      `--artifact=${built.artifact}`,
      `--sha256=${built.hash}`,
      `--expected-sha=${sha}`,
      '--apply',
      '--activate',
      '--start',
    ], common);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /refusing start: chefgroep-commander.service scope=system/);
    assert.equal(fs.existsSync(path.join(layout.config, '..', 'systemd', 'user', 'chefgroep-commander.service')), false);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
    fs.rmSync(layout.home, { recursive: true, force: true });
  }
});

test('install-artifact --apply on a system unit stages a release and skips the user unit', () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-arm-stage-'));
  const layout = installHome();
  try {
    const built = sourceArtifact(work);
    const result = run('bash', [
      'deploy/linux/install-artifact.sh',
      `--artifact=${built.artifact}`,
      `--sha256=${built.hash}`,
      `--expected-sha=${sha}`,
      '--apply',
    ], {
      HOME: layout.home,
      XDG_CONFIG_HOME: path.join(layout.home, '.config'),
      COMMANDER_SERVICE_SCOPE_FIXTURE: systemFixture(),
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /user_unit=skipped/);
    assert.match(result.stdout, /service_scope=system/);
    assert.equal(fs.readFileSync(path.join(layout.current, 'marker'), 'utf8'), 'live-source-tree\n');
    assert.equal(fs.existsSync(path.join(layout.installRoot, 'releases', sha, 'release-manifest.json')), true);
    assert.equal(fs.existsSync(path.join(layout.home, '.config', 'systemd', 'user', 'chefgroep-commander.service')), false);
    assert.equal(fs.readFileSync(layout.envFile, 'utf8'), layout.envBody);
    for (const ext of ['service', 'timer']) {
      assert.equal(fs.existsSync(path.join(layout.home, '.config/systemd/user', `chefgroep-commander-update-check.${ext}`)), false);
    }
    assert.equal(fs.readFileSync(layout.envFile, 'utf8').includes('COMMANDER_COMMANDERD_BIN='), false);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
    fs.rmSync(layout.home, { recursive: true, force: true });
  }
});

test('rollback refuses user-manager restart and vendor stop when a system unit owns the service', () => {
  const layout = installHome();
  try {
    const env = {
      HOME: layout.home,
      XDG_CONFIG_HOME: path.join(layout.home, '.config'),
      COMMANDER_SERVICE_SCOPE_FIXTURE: systemFixture(),
    };
    let result = run('bash', ['deploy/linux/rollback.sh', '--to=previous', '--apply', '--restart'], env);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /refusing restart: chefgroep-commander.service scope=system/);
    result = run('bash', ['deploy/linux/rollback.sh', '--to=vendor', '--apply'], env);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /refusing vendor rollback: scope=system/);
    assert.equal(fs.readFileSync(path.join(layout.current, 'marker'), 'utf8'), 'live-source-tree\n');
  } finally {
    fs.rmSync(layout.home, { recursive: true, force: true });
  }
});

test('preserve-directory-current moves a stopped directory current and refuses a live one', () => {
  const layout = installHome();
  try {
    const base = {
      HOME: layout.home,
      COMMANDER_SERVICE_SCOPE_FIXTURE: systemFixture({ systemActive: 'active' }),
    };
    let result = run('bash', ['deploy/linux/preserve-directory-current.sh'], base);
    assert.notEqual(result.status, 0);
    assert.match(result.stdout, /blocked=service-active/);
    assert.equal(fs.existsSync(path.join(layout.current, 'marker')), true);

    result = run('bash', ['deploy/linux/preserve-directory-current.sh', '--apply'], {
      HOME: layout.home,
      COMMANDER_SERVICE_SCOPE_FIXTURE: systemFixture({ systemActive: 'inactive', systemEnabled: 'enabled' }),
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /preserved=1/);
    assert.equal(fs.existsSync(layout.current), false);
    assert.equal(fs.readFileSync(path.join(layout.installRoot, 'preserved-source', 'marker'), 'utf8'), 'live-source-tree\n');

    result = run('bash', ['deploy/linux/preserve-directory-current.sh', '--apply'], {
      HOME: layout.home,
      COMMANDER_SERVICE_SCOPE_FIXTURE: systemFixture({ systemActive: 'inactive', systemEnabled: 'enabled' }),
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /current is not a directory/);
  } finally {
    fs.rmSync(layout.home, { recursive: true, force: true });
  }
});

test('isolated service-scope fails closed without an explicit fixture', () => {
  const installRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-scope-root-'));
  try {
    // Allowlist env: an ambient COMMANDER_SERVICE_SCOPE_FIXTURE must not leak in.
    const isolated = { PATH: process.env.PATH, COMMANDER_TEST_ISOLATED: '1' };
    const missing = spawnSync(
      process.execPath,
      ['deploy/linux/service-scope.mjs', `--install-root=${installRoot}`],
      { cwd: root, encoding: 'utf8', env: isolated }
    );
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /COMMANDER_SERVICE_SCOPE_FIXTURE/);

    const malformed = spawnSync(
      process.execPath,
      ['deploy/linux/service-scope.mjs', `--install-root=${installRoot}`],
      {
        cwd: root,
        encoding: 'utf8',
        env: { ...isolated, COMMANDER_SERVICE_SCOPE_FIXTURE: 'not-json' },
      }
    );
    assert.notEqual(malformed.status, 0);
    assert.match(malformed.stderr, /COMMANDER_SERVICE_SCOPE_FIXTURE is not JSON/);

    const scoped = spawnSync(
      process.execPath,
      ['deploy/linux/service-scope.mjs', `--install-root=${installRoot}`],
      {
        cwd: root,
        encoding: 'utf8',
        env: { ...isolated, COMMANDER_SERVICE_SCOPE_FIXTURE: systemFixture({ systemFragment: '', systemActive: 'inactive', systemEnabled: 'disabled' }) },
      }
    );
    assert.equal(scoped.status, 0, scoped.stderr);
    assert.match(scoped.stdout, /^scope=none$/m);
    assert.match(scoped.stdout, /^activate_allowed=yes$/m);
    assert.match(scoped.stdout, /^user_start_allowed=yes$/m);
  } finally {
    fs.rmSync(installRoot, { recursive: true, force: true });
  }
});

test('doctor reports the system manager when that unit owns the service', () => {
  const layout = installHome();
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-arm-bin-'));
  const log = path.join(bin, 'systemctl.log');
  try {
    fs.writeFileSync(path.join(bin, 'systemctl'), `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(log)}\nif [ "$1" = "--user" ]; then echo inactive; exit 3; fi\ncase "$1" in is-active|is-enabled) echo active; exit 0;; esac\necho unexpected\nexit 1\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'curl'), '#!/bin/sh\necho curl-failed >&2\nexit 22\n', { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'ss'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    fs.writeFileSync(path.join(bin, 'pgrep'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    const result = run('bash', ['deploy/linux/doctor.sh'], {
      PATH: `${bin}:${process.env.PATH}`,
      HOME: layout.home,
      XDG_CONFIG_HOME: path.join(layout.home, '.config'),
      COMMANDER_HOST: '127.0.0.1',
      COMMANDER_PORT: '18791',
      COMMANDER_SERVICE_SCOPE_FIXTURE: systemFixture(),
    });
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stdout, /service_scope=system/);
    assert.match(result.stdout, /service_active=active/);
    const calls = fs.readFileSync(log, 'utf8');
    assert.match(calls, /^is-active /m);
    assert.doesNotMatch(calls, /--user/);
  } finally {
    fs.rmSync(layout.home, { recursive: true, force: true });
    fs.rmSync(bin, { recursive: true, force: true });
  }
});
