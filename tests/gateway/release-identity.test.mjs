import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { readGatewayReleaseIdentity } from '../../packages/gateway/src/release-identity.mjs';

function fixture(parent, sha) {
  const release = path.join(parent, sha);
  fs.cpSync(path.resolve('packages'), path.join(release, 'packages'), { recursive: true });
  fs.writeFileSync(path.join(release, 'package.json'), '{"type":"module"}');
  fs.mkdirSync(path.join(release, 'bin'));
  const binary = path.join(release, 'bin/commanderd');
  const contents = '#!/bin/sh\necho "usage: commanderd <command>" >&2\nexit 2\n';
  fs.writeFileSync(binary, contents, { mode: 0o700 });
  const manifest = {
    product: 'chefgroep-commander',
    schema_version: 2,
    version: '0.2.3',
    git_sha: sha,
    commanderd_path: 'bin/commanderd',
    commanderd_sha256: createHash('sha256').update(contents).digest('hex'),
  };
  const manifestPath = path.join(release, 'release-manifest.json');
  fs.writeFileSync(manifestPath, JSON.stringify(manifest));
  return {
    release,
    binary,
    manifest,
    manifestPath,
    moduleUrl: pathToFileURL(path.join(release, 'packages/gateway/src/server.mjs')),
  };
}

test('health keeps the loaded release identity across a current symlink switch until gateway restart', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-startup-identity-'));
  let gateway;
  try {
    const old = fixture(root, 'a'.repeat(40));
    const next = fixture(root, 'b'.repeat(40));
    const current = path.join(root, 'current');
    fs.symlinkSync(old.release, current);
    const options = {
      deviceId: 'dev_release_identity',
      cwd: root,
      allowedDirectories: [root],
      nativeCommanderdPath: path.join(current, 'bin/commanderd'),
    };
    const oldModule = await import(
      pathToFileURL(path.join(current, 'packages/gateway/src/server.mjs'))
    );
    gateway = oldModule.createGateway(options);
    let address = await gateway.listen();
    const health = async () => (await fetch(address.healthUrl)).json();
    assert.equal((await health()).release.source_sha, old.manifest.git_sha);
    fs.unlinkSync(current);
    fs.symlinkSync(next.release, current);
    assert.equal((await health()).release.source_sha, old.manifest.git_sha);
    assert.notEqual(
      (await health()).release.source_sha,
      JSON.parse(fs.readFileSync(path.join(current, 'release-manifest.json'))).git_sha
    );
    await gateway.close();
    gateway = null;
    // A fresh Node process resolves current again; avoid this test process's ESM resolution cache.
    const nextModule = await import(next.moduleUrl);
    gateway = nextModule.createGateway(options);
    address = await gateway.listen();
    assert.equal((await health()).release.source_sha, next.manifest.git_sha);
  } finally {
    await gateway?.close();
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('startup release identity fails closed for changed binary, wrong path SHA, and symlinked manifest', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-invalid-identity-'));
  try {
    const item = fixture(root, 'a'.repeat(40));
    const originalBinary = fs.readFileSync(item.binary);
    assert.equal(
      readGatewayReleaseIdentity(item.moduleUrl, item.binary)?.source_sha,
      item.manifest.git_sha
    );
    fs.appendFileSync(item.binary, '# changed\n');
    assert.equal(readGatewayReleaseIdentity(item.moduleUrl, item.binary), null);
    fs.writeFileSync(item.binary, originalBinary);
    fs.writeFileSync(
      item.manifestPath,
      JSON.stringify({ ...item.manifest, git_sha: 'b'.repeat(40) })
    );
    assert.equal(readGatewayReleaseIdentity(item.moduleUrl, item.binary), null);
    fs.writeFileSync(item.manifestPath, JSON.stringify(item.manifest));
    const other = path.join(root, 'manifest-copy.json');
    fs.renameSync(item.manifestPath, other);
    fs.symlinkSync(other, item.manifestPath);
    assert.equal(readGatewayReleaseIdentity(item.moduleUrl, item.binary), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
