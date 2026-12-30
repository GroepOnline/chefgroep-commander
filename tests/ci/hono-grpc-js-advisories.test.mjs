import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const mcpDir = path.join(root, 'packages/mcp-cloudflare');

const rootManifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const rootLock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
const mcpManifest = JSON.parse(fs.readFileSync(path.join(mcpDir, 'package.json'), 'utf8'));
const mcpLock = JSON.parse(fs.readFileSync(path.join(mcpDir, 'package-lock.json'), 'utf8'));

function parseSemver(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version ?? '');
  assert.ok(match, `expected exact semver, got ${JSON.stringify(version)}`);
  return match.slice(1).map(Number);
}

function compareSemver(a, b) {
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return 0;
}

function parseCaretFloor(range) {
  const match = /^\^(\d+\.\d+\.\d+)$/.exec(range ?? '');
  assert.ok(match, `expected caret floor override (^x.y.z), got ${JSON.stringify(range)}`);
  return parseSemver(match[1]);
}

function resolvedCopies(lock, name) {
  return Object.entries(lock.packages ?? {}).filter(
    ([location]) =>
      location === `node_modules/${name}` || location.endsWith(`/node_modules/${name}`)
  );
}

// GHSA-fchq-xxfc-3c5m: hono <4.13.26 is vulnerable; 5.x breaks @modelcontextprotocol/sdk (^4.11.4).
test('mcp-cloudflare uses a patched 4.x caret floor for hono and resolves hono >= 4.13.26', () => {
  const floor = parseCaretFloor(mcpManifest.overrides?.hono);
  assert.equal(floor[0], 4, `hono override must stay on 4.x, got ${mcpManifest.overrides?.hono}`);
  assert.ok(
    compareSemver(floor, [4, 13, 26]) >= 0,
    `hono override ${mcpManifest.overrides?.hono} is below patched floor ^4.13.26`
  );

  const copies = resolvedCopies(mcpLock, 'hono');
  assert.ok(copies.length > 0, 'hono disappeared from packages/mcp-cloudflare/package-lock.json');
  for (const [location, entry] of copies) {
    const version = parseSemver(entry.version);
    assert.equal(version[0], 4, `${location}@${entry.version} left the 4.x line`);
    assert.ok(
      compareSemver(version, [4, 13, 26]) >= 0,
      `${location}@${entry.version} is vulnerable to GHSA-fchq-xxfc-3c5m`
    );
  }
});

// GHSA-f596-whhp-79r4: @grpc/grpc-js >=1.14.0 <=1.14.5 is vulnerable.
test('root manifest uses a patched 1.x caret floor for @grpc/grpc-js and resolves >= 1.14.6', () => {
  const floor = parseCaretFloor(rootManifest.overrides?.['@grpc/grpc-js']);
  assert.equal(
    floor[0],
    1,
    `@grpc/grpc-js override must stay on 1.x, got ${rootManifest.overrides?.['@grpc/grpc-js']}`
  );
  assert.ok(
    compareSemver(floor, [1, 14, 6]) >= 0,
    `@grpc/grpc-js override ${rootManifest.overrides?.['@grpc/grpc-js']} is below patched floor ^1.14.6`
  );

  const copies = resolvedCopies(rootLock, '@grpc/grpc-js');
  assert.ok(copies.length > 0, '@grpc/grpc-js disappeared from root package-lock.json');
  for (const [location, entry] of copies) {
    const version = parseSemver(entry.version);
    assert.equal(version[0], 1, `${location}@${entry.version} left the 1.x line`);
    assert.ok(
      compareSemver(version, [1, 14, 6]) >= 0,
      `${location}@${entry.version} is vulnerable to GHSA-f596-whhp-79r4`
    );
  }
});
