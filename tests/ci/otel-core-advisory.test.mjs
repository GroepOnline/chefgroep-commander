import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));

test('package manifest retains the security override when branches are combined', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(manifest.overrides?.['@opentelemetry/core'], '2.10.0');
  for (const [location, entry] of Object.entries(lock.packages ?? {})) {
    if (location.endsWith('node_modules/@opentelemetry/core')) {
      assert.equal(entry.version, manifest.overrides['@opentelemetry/core'], location);
    }
  }
});

function dependencyPins(value, dependency) {
  if (!value || typeof value !== 'object') return [];
  const pins = [];
  for (const [key, nested] of Object.entries(value)) {
    if (key === dependency && typeof nested === 'string') pins.push(nested);
    pins.push(...dependencyPins(nested, dependency));
  }
  return pins;
}

// GHSA-8988-4f7v-96qf / CVE-2026-54285: core <2.8.0 is vulnerable.
test('all locked OpenTelemetry core copies are patched, including nested Sentry copies', () => {
  const entries = Object.entries(lock.packages ?? {}).filter(([location]) =>
    location.endsWith('node_modules/@opentelemetry/core'));
  assert.ok(entries.length > 0, 'dependency disappeared; review the advisory guard');
  for (const [location, packageInfo] of entries) {
    const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(packageInfo.version ?? '');
    assert.ok(match, `${location}: invalid pinned version`);
    const [major, minor] = match.slice(1).map(Number);
    assert.ok(major > 2 || (major === 2 && minor >= 8),
      `${location}@${packageInfo.version} is vulnerable to GHSA-8988-4f7v-96qf`);
  }
  const pinned = dependencyPins(lock, '@opentelemetry/core')
    .filter((version) => /^\d+\.\d+\.\d+$/.test(version));
  assert.ok(pinned.length > 0, 'lockfile has no OpenTelemetry core dependency pins');
  for (const version of pinned) {
    const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
    const [major, minor] = match.slice(1).map(Number);
    assert.ok(major > 2 || (major === 2 && minor >= 8),
      `lock still pins vulnerable @opentelemetry/core@${version}`);
  }
});
