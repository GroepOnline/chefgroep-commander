import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

// 1GR-692. The ChatGPT site workspace is its own npm root, so root overrides
// do not reach it. Pin the versions that npm audit proves clean; the donor
// snapshot is a second npm root whose lockfile is deliberately omitted by
// policy (not an installable production package), so Dependabot never scans
// it. scripts/import-upstream.sh re-applies both decisions on the next import.
const siteRoot = fileURLToPath(
  new URL('../../integrations/chatgpt-sites-commander/', import.meta.url)
);
const manifest = JSON.parse(fs.readFileSync(path.join(siteRoot, 'package.json'), 'utf8'));
const lock = JSON.parse(fs.readFileSync(path.join(siteRoot, 'package-lock.json'), 'utf8'));
const donorRoot = fileURLToPath(
  new URL('../../vendor/upstream-desktop-commander/', import.meta.url)
);
const donorManifest = JSON.parse(fs.readFileSync(path.join(donorRoot, 'package.json'), 'utf8'));
const donorProvenance = fs.readFileSync(path.join(donorRoot, 'PROVENANCE.txt'), 'utf8');
const importScript = fs.readFileSync(
  new URL('../../scripts/import-upstream.sh', import.meta.url),
  'utf8'
);

const RESOLVED = Object.freeze({
  'image-size': '2.0.3',
  react: '19.3.1',
  'react-dom': '19.3.1',
  'react-server-dom-webpack': '19.3.1',
  sharp: '0.35.5',
  tinypool: '2.1.2',
  undici: '7.30.1',
  vite: '8.4.5',
  ws: '8.23.1',
});

const bare = (version) => String(version).replace(/^(?:>=|[~^])/, '');
const REQUIRED_PRESENT = Object.freeze([
  'react',
  'react-dom',
  'react-server-dom-webpack',
  'sharp',
  'tinypool',
  'undici',
  'vite',
  'ws',
]);
const MAY_BE_ABSENT = Object.freeze(['image-size']);

function resolvedCopies(name) {
  return Object.entries(lock.packages ?? {}).filter(
    ([location]) =>
      location === `node_modules/${name}` || location.endsWith(`/node_modules/${name}`)
  );
}

test('chatgpt site manifest pins the audited-clean versions', () => {
  assert.equal(bare(manifest.dependencies.react), RESOLVED.react);
  assert.equal(bare(manifest.dependencies['react-dom']), RESOLVED['react-dom']);
  assert.equal(
    bare(manifest.dependencies['react-server-dom-webpack']),
    RESOLVED['react-server-dom-webpack']
  );
  assert.equal(bare(manifest.dependencies.vinext), '1.4.9');
  assert.equal(bare(manifest.devDependencies.vite), RESOLVED.vite);
  for (const name of ['image-size', 'sharp', 'tinypool', 'undici', 'ws']) {
    assert.equal(manifest.overrides?.[name], `>=${RESOLVED[name]}`, name);
  }
  assert.equal(manifest.overrides?.fflate, '^0.7.5');
  assert.equal(manifest.overrides?.['fast-uri'], '^3.1.9');
});

test('chatgpt site lockfile resolves every vulnerable copy to the patched pin', () => {
  for (const name of REQUIRED_PRESENT) {
    const copies = resolvedCopies(name);
    assert.ok(copies.length > 0, `${name} disappeared from the lockfile`);
    for (const [location, entry] of copies) {
      assert.equal(entry.version, RESOLVED[name], location);
    }
  }
  for (const name of MAY_BE_ABSENT) {
    for (const [location, entry] of resolvedCopies(name)) {
      assert.equal(entry.version, RESOLVED[name], location);
    }
  }
});

test('donor snapshot omits the non-production lockfile and documents it', () => {
  assert.equal(fs.existsSync(path.join(donorRoot, 'package-lock.json')), false);
  assert.match(donorProvenance, /omitted_from_snapshot:.*package-lock\.json/);
  assert.match(importScript, /--exclude 'package-lock\.json'/);
  // The manifest pins stay so a future import cannot silently resolve donors
  // that the fleet baseline already replaced.
  assert.equal(donorManifest.dependencies.sharp, '0.35.5');
  assert.equal(donorManifest.overrides.ws, '8.21.0');
});
