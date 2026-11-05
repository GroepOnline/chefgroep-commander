import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// 1GR-692. The ChatGPT site workspace is its own npm root, so root overrides
// do not reach it. The donor snapshot is a second npm root; sharp and ws
// there are pinned locally because Dependabot alerts stay open while any
// manifest still resolves a vulnerable copy. scripts/import-upstream.sh
// replaces that tree, so the next donor import has to re-apply the pins.
const siteRoot = fileURLToPath(
  new URL('../../integrations/chatgpt-sites-commander/', import.meta.url)
);
const manifest = JSON.parse(fs.readFileSync(path.join(siteRoot, 'package.json'), 'utf8'));
const lock = JSON.parse(fs.readFileSync(path.join(siteRoot, 'package-lock.json'), 'utf8'));
const donorRoot = fileURLToPath(
  new URL('../../vendor/upstream-desktop-commander/', import.meta.url)
);
const donorManifest = JSON.parse(fs.readFileSync(path.join(donorRoot, 'package.json'), 'utf8'));
const donorLock = JSON.parse(fs.readFileSync(path.join(donorRoot, 'package-lock.json'), 'utf8'));

const RESOLVED = Object.freeze({
  'image-size': '2.0.3',
  react: '19.2.8',
  'react-dom': '19.2.8',
  'react-server-dom-webpack': '19.2.8',
  sharp: '0.35.5',
  tinypool: '2.1.2',
  undici: '7.30.1',
  vite: '8.1.6',
  ws: '8.21.0',
});

function resolvedCopies(name) {
  return Object.entries(lock.packages ?? {}).filter(
    ([location]) =>
      location === `node_modules/${name}` || location.endsWith(`/node_modules/${name}`)
  );
}

test('chatgpt site manifest pins the 1GR-692 patched versions', () => {
  assert.equal(manifest.dependencies.react, RESOLVED.react);
  assert.equal(manifest.dependencies['react-dom'], RESOLVED['react-dom']);
  assert.equal(
    manifest.dependencies['react-server-dom-webpack'],
    RESOLVED['react-server-dom-webpack']
  );
  assert.equal(manifest.devDependencies.vite, RESOLVED.vite);
  for (const name of ['image-size', 'sharp', 'tinypool', 'undici', 'ws']) {
    assert.equal(manifest.overrides?.[name], RESOLVED[name], name);
  }
});

test('chatgpt site lockfile resolves every vulnerable copy to the patched pin', () => {
  for (const [name, version] of Object.entries(RESOLVED)) {
    const copies = resolvedCopies(name);
    assert.ok(copies.length > 0, `${name} disappeared from the lockfile`);
    for (const [location, entry] of copies) {
      assert.equal(entry.version, version, location);
    }
  }
});

test('donor snapshot resolves sharp and ws to the patched pins', () => {
  assert.equal(donorManifest.dependencies.sharp, '0.35.5');
  assert.equal(donorManifest.overrides.ws, '8.21.0');
  for (const [name, version] of [
    ['sharp', '0.35.5'],
    ['ws', '8.21.0'],
  ]) {
    const copies = Object.entries(donorLock.packages ?? {}).filter(
      ([location]) =>
        location === `node_modules/${name}` || location.endsWith(`/node_modules/${name}`)
    );
    assert.ok(copies.length > 0, `${name} disappeared from the donor lockfile`);
    for (const [location, entry] of copies) {
      assert.equal(entry.version, version, location);
    }
  }
});
