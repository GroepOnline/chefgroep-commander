import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  parseTag, compareSemver, readInstalledVersion, decideUpdate, pickAssets,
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

test('pickAssets accepts exactly one tarball plus its sidecar', () => {
  const assets = (names) => names.map((name) => ({ name, url: `https://x/${name}` }));
  const good = pickAssets(assets([
    'chefgroep-commander-ac2d6247735c-x86_64-unknown-linux-gnu.tar.gz',
    'chefgroep-commander-ac2d6247735c-x86_64-unknown-linux-gnu.tar.gz.sha256',
    'SHA256SUMS',
  ]), { platform: 'linux', arch: 'x64' });
  assert.equal(good.tarball.name, 'chefgroep-commander-ac2d6247735c-x86_64-unknown-linux-gnu.tar.gz');
  assert.equal(good.sidecar.name, 'chefgroep-commander-ac2d6247735c-x86_64-unknown-linux-gnu.tar.gz.sha256');
  assert.equal(pickAssets(assets(['a.tar.gz', 'b.tar.gz', 'a.tar.gz.sha256', 'b.tar.gz.sha256'])), null);
  assert.equal(pickAssets(assets(['a.tar.gz', 'SHA256SUMS'])), null);
});


test('multi-architecture releases select only the host-native artifact and fail closed on ambiguity', () => {
  const x64 = 'chefgroep-commander-ac2d6247735c-x86_64-unknown-linux-gnu.tar.gz';
  const arm64 = 'chefgroep-commander-ac2d6247735c-aarch64-unknown-linux-gnu.tar.gz';
  const assets = [x64, `${x64}.sha256`, arm64, `${arm64}.sha256`].map((name) => ({ name }));
  const options = { platform: 'linux', arch: 'arm64' };
  assert.equal(pickAssets(assets, options).tarball.name, arm64);
  assert.equal(pickAssets(assets, { platform: 'linux', arch: 'x64' }).tarball.name, x64);
  assert.equal(pickAssets(assets, { platform: 'darwin', arch: 'arm64' }), null);
  assert.equal(pickAssets(assets.slice(0, 2), options), null);
  assert.equal(pickAssets([...assets, { name: arm64 }], options), null);
  assert.equal(pickAssets([...assets, { name: `${arm64}.sha256` }], options), null);
});
