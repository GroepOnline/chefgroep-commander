import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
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
