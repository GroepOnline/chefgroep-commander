import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ALL_INACTIVE_SERVICE_SCOPE_FIXTURE, writeInstallerArtifact } from '../deploy/fixtures/installer-artifact.mjs';
import {
  parseTag, compareSemver, readInstalledVersion, decideUpdate, pickAssets, hostNativeTarget,
} from '../../deploy/linux/check-update.mjs';

test('parseTag accepts strict v-semver and rejects everything else', () => {
  assert.deepEqual(parseTag('v0.2.4'), [0, 2, 4]);
  assert.equal(parseTag('v1.2'), null);
  assert.equal(parseTag('0.2.4'), null);
  assert.equal(parseTag('v0.2.4-rc1'), null);
  assert.equal(parseTag(null), null);
});

test('compareSemver orders major, minor, patch', () => {
  assert.equal(compareSemver([0, 2, 4], [0, 2, 5]), -1);
  assert.equal(compareSemver([0, 3, 0], [0, 2, 99]), 1);
  assert.equal(compareSemver([1, 0, 0], [1, 0, 0]), 0);
});

test('readInstalledVersion reads current/release-manifest.json', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-update-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'current'), { recursive: true });
  fs.writeFileSync(path.join(root, 'current', 'release-manifest.json'), JSON.stringify({
    product: 'chefgroep-commander', schema_version: 2, version: '0.2.4', git_sha: 'ac2d624',
  }));
  assert.deepEqual(readInstalledVersion(root), { version: '0.2.4', gitSha: 'ac2d624' });
  assert.equal(readInstalledVersion('/nonexistent-commander-root'), null);
});

test('decideUpdate reports available only on older installed semver', () => {
  assert.equal(decideUpdate({ version: '0.2.4' }, 'v0.2.5'), 'available');
  assert.equal(decideUpdate({ version: '0.2.4' }, 'v0.2.4'), 'current');
  assert.equal(decideUpdate({ version: '0.2.4' }, 'v0.3.0'), 'available');
  assert.equal(decideUpdate({ version: '0.2.4' }, 'vfoo'), 'unknown');
});

test('pickAssets accepts the host native tarball plus its sidecar', () => {
  const assets = (names) => names.map((name) => ({ name, url: `https://x/${name}` }));
  const host = 'x86_64-unknown-linux-gnu';
  const arm = 'aarch64-unknown-linux-gnu';
  const x64Name = 'chefgroep-commander-ac2d6247735c-x86_64-unknown-linux-gnu.tar.gz';
  const armName = 'chefgroep-commander-ac2d6247735c-aarch64-unknown-linux-gnu.tar.gz';
  const good = pickAssets(assets([x64Name, `${x64Name}.sha256`, 'SHA256SUMS']), host);
  assert.equal(good.tarball.name, x64Name);
  assert.equal(good.sidecar.name, `${x64Name}.sha256`);
  assert.equal(pickAssets(assets([x64Name, `${x64Name}.sha256`, armName, `${armName}.sha256`]), arm).tarball.name, armName);
  assert.equal(pickAssets(assets([x64Name, `${x64Name}.sha256`]), arm), null);
  assert.equal(pickAssets(assets(['a.tar.gz', 'b.tar.gz', 'a.tar.gz.sha256', 'b.tar.gz.sha256']), host), null);
  assert.equal(pickAssets(assets(['chefgroep-commander-ac2d6247735c.tar.gz', 'SHA256SUMS']), host), null);
  assert.equal(pickAssets(assets([x64Name, `${x64Name}.sha256`]), null), null);
  assert.equal(pickAssets(assets([x64Name, `${x64Name}.sha256`, `${x64Name}.sha256`]), host), null);
  const checker = fs.readFileSync(new URL('../../deploy/linux/check-update.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(checker, /Authorization: Bearer/, 'tokens must not be passed in process arguments');
});

test('hostNativeTarget maps Linux arches and refuses others', () => {
  assert.equal(hostNativeTarget('linux', 'x64'), 'x86_64-unknown-linux-gnu');
  assert.equal(hostNativeTarget('linux', 'arm64'), 'aarch64-unknown-linux-gnu');
  assert.equal(hostNativeTarget('linux', 'ia32'), null);
  assert.equal(hostNativeTarget('darwin', 'arm64'), null);
});

test('update check fails closed when release lookup exceeds its deadline', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-update-timeout-'));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-update-bin-'));
  try {
    fs.mkdirSync(path.join(root, 'current'), { recursive: true });
    fs.writeFileSync(path.join(root, 'current', 'release-manifest.json'), JSON.stringify({
      product: 'chefgroep-commander', version: '0.2.3', git_sha: 'ac2d624',
    }));
    fs.writeFileSync(path.join(bin, 'gh'), '#!/bin/sh\nsleep 30\n', { mode: 0o700 });
    const script = fileURLToPath(new URL('../../deploy/linux/check-update.mjs', import.meta.url));
    const started = Date.now();
    const result = spawnSync(process.execPath, [script, `--install-root=${root}`], {
      encoding: 'utf8',
      timeout: 5000,
      env: {
        PATH: `${bin}:/usr/bin:/bin`,
        HOME: root,
        COMMANDER_UPDATE_CHECK_TIMEOUT_MS: '200',
      },
    });
    assert.ok(Date.now() - started < 4000, 'lookup was not bounded');
    assert.equal(result.status, 4, result.stderr);
    assert.match(result.stderr, /unable to determine latest release/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(bin, { recursive: true, force: true });
  }
});

test('update check timer does not start a login shell', () => {
  const unit = fs.readFileSync(new URL('../../deploy/linux/chefgroep-commander-update-check.service', import.meta.url), 'utf8');
  assert.doesNotMatch(unit, /bash -lc/);
  assert.match(unit, /^ExecStart=%h\/\.local\/share\/chefgroep-commander\/current\/deploy\/linux\/update\.sh --check$/m);
  assert.match(unit, /^SuccessExitStatus=3$/m);
});

test('activated user artifact supplies a disabled, runnable check-only timer', { skip: !hostNativeTarget() }, (t) => {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-installed-awareness-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const built = writeInstallerArtifact({ root, dir: home, sha: 'b'.repeat(40), manifest: { version: '0.3.8' } });
  const units = path.join(home, '.config/systemd/user');
  const bin = path.join(home, 'bin');
  fs.mkdirSync(bin);
  const target = hostNativeTarget();
  assert.ok(target, 'fixture requires a supported Linux target');
  const name = `chefgroep-commander-101e59f68860-${target}.tar.gz`;
  const release = { tag_name: 'v0.3.9', assets: [name, `${name}.sha256`].map((name) => ({ name })) };
  const env = {
    PATH: `${bin}:${path.dirname(process.execPath)}:/usr/bin:/bin`,
    HOME: home, XDG_CONFIG_HOME: path.join(home, '.config'),
    COMMANDER_TEST_ISOLATED: '1', COMMANDER_SERVICE_SCOPE_FIXTURE: ALL_INACTIVE_SERVICE_SCOPE_FIXTURE,
    COMMANDER_AUTO_UPDATE: '1', FAKE_RELEASE: JSON.stringify(release),
  };
  fs.writeFileSync(path.join(bin, 'gh'), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$HOME/gh.log"\nprintf "%s\\n" "$FAKE_RELEASE"\n', { mode: 0o700 });
  fs.writeFileSync(path.join(bin, 'systemctl'), '#!/bin/sh\necho "$*" >> "$HOME/systemctl.log"; exit 1\n', { mode: 0o700 });
  const args = [path.join(root, 'deploy/linux/install-artifact.sh'), `--artifact=${built.artifact}`, `--sha256=${built.hash}`, '--apply'];
  const unitName = 'chefgroep-commander-update-check';
  const unit = (ext) => path.join(units, `${unitName}.${ext}`);
  const stage = spawnSync('bash', args, { env, encoding: 'utf8' });
  assert.equal(stage.status, 0, stage.stderr);
  assert.equal(fs.existsSync(unit('timer')), false, 'stage-only must not touch the running schedule');
  const active = spawnSync('bash', [...args, '--activate'], { env, encoding: 'utf8' });
  assert.equal(active.status, 0, active.stderr);
  for (const ext of ['service', 'timer']) {
    assert.equal(fs.readFileSync(unit(ext), 'utf8'), fs.readFileSync(path.join(root, 'deploy/linux', `${unitName}.${ext}`), 'utf8'));
  }
  assert.equal(fs.existsSync(path.join(units, 'timers.target.wants', `${unitName}.timer`)), false);
  assert.equal(fs.existsSync(path.join(home, 'systemctl.log')), false);
  const exec = fs.readFileSync(unit('service'), 'utf8').match(/^ExecStart=(%h\/\S+) (--check)$/m);
  assert.ok(exec, 'installed service must invoke only the check');
  const check = spawnSync(exec[1].replace('%h', home), [exec[2]], { env, encoding: 'utf8' });
  assert.equal(check.status, 3, check.stderr);
  assert.equal(JSON.parse(check.stdout).assets.tarball.name, name);
  assert.equal(fs.readFileSync(path.join(home, 'gh.log'), 'utf8').trim(), 'api repos/GroepOnline/chefgroep-commander/releases/latest');
  // The operator owns timer enablement. Re-activation must preserve an existing opt-in.
  const wants = path.join(units, 'timers.target.wants');
  fs.mkdirSync(wants);
  const optedIn = path.join(wants, `${unitName}.timer`);
  fs.symlinkSync(`../${unitName}.timer`, optedIn);
  const again = spawnSync('bash', [...args, '--activate'], { env, encoding: 'utf8' });
  assert.equal(again.status, 0, again.stderr);
  assert.equal(fs.readlinkSync(optedIn), `../${unitName}.timer`);
  assert.equal(fs.existsSync(path.join(home, 'systemctl.log')), false);
});

for (const kind of ['mask', 'custom-timer', 'custom-service', 'symlink']) {
  test('activation preserves operator-controlled check units: ' + kind, { skip: !hostNativeTarget() }, (t) => {
    const root = fileURLToPath(new URL('../..', import.meta.url));
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-operator-unit-'));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const built = writeInstallerArtifact({ root, dir: home, sha: 'c'.repeat(40) });
    const units = path.join(home, '.config/systemd/user');
    fs.mkdirSync(units, { recursive: true });
    const bin = path.join(home, 'bin');
    fs.mkdirSync(bin);
    fs.writeFileSync(path.join(bin, 'systemctl'), '#!/bin/sh\necho unexpected >> "$HOME/systemctl.log"; exit 1\n', { mode: 0o700 });
    fs.writeFileSync(path.join(bin, 'gh'), '#!/bin/sh\necho unexpected >> "$HOME/gh.log"; exit 1\n', { mode: 0o700 });
    const env = {
      PATH: bin + ':' + path.dirname(process.execPath) + ':/usr/bin:/bin',
      HOME: home, XDG_CONFIG_HOME: path.join(home, '.config'),
      COMMANDER_TEST_ISOLATED: '1', COMMANDER_SERVICE_SCOPE_FIXTURE: ALL_INACTIVE_SERVICE_SCOPE_FIXTURE,
    };
    const name = 'chefgroep-commander-update-check';
    const timer = path.join(units, name + '.timer');
    const service = path.join(units, name + '.service');
    const target = kind === 'custom-service' ? service : timer;
    const custom = '[Unit]\nDescription=Operator controlled\n';
    const external = path.join(home, 'operator-unit');
    if (kind === 'mask') fs.symlinkSync('/dev/null', target);
    else if (kind === 'symlink') {
      fs.writeFileSync(external, custom);
      fs.symlinkSync(external, target);
    } else fs.writeFileSync(target, custom);
    const args = [path.join(root, 'deploy/linux/install-artifact.sh'), '--artifact=' + built.artifact, '--sha256=' + built.hash, '--apply', '--activate'];
    const result = spawnSync('bash', args, { env, encoding: 'utf8' });
    if (kind === 'mask') {
      assert.equal(result.status, 0, result.stderr);
      assert.equal(fs.readlinkSync(timer), '/dev/null');
      assert.ok(fs.existsSync(service), 'missing companion service must be installed');
    } else {
      assert.equal(result.status, 1, result.stdout + result.stderr);
      assert.match(result.stderr, /refusing to overwrite operator-managed update unit/);
      if (kind === 'symlink') {
        assert.equal(fs.readlinkSync(target), external);
        assert.equal(fs.readFileSync(external, 'utf8'), custom);
      } else assert.equal(fs.readFileSync(target, 'utf8'), custom);
      assert.equal(fs.existsSync(target === timer ? service : timer), false, 'preflight must not partially install the pair');
      assert.equal(fs.existsSync(path.join(home, '.local/share/chefgroep-commander/current')), false);
    }
    assert.equal(fs.existsSync(path.join(home, 'systemctl.log')), false);
    assert.equal(fs.existsSync(path.join(home, 'gh.log')), false);
  });
}
