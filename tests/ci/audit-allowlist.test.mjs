import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  collectAdvisoryIds,
  loadAllowlist,
  unallowedIds,
} from '../../scripts/ci/npm-audit-check.mjs';

const REPORT = {
  vulnerabilities: {
    picomatch: {
      severity: 'high',
      via: [
        {
          source: 1100000,
          name: 'picomatch',
          url: 'https://github.com/advisories/GHSA-fc5q-39xc-vjpf',
        },
      ],
    },
    'lint-staged': {
      severity: 'high',
      via: ['micromatch'], // string via: advisory lives on the dep entry
    },
    micromatch: {
      severity: 'high',
      via: [
        {
          name: 'picomatch',
          url: 'https://github.com/advisories/GHSA-fc5q-39xc-vjpf',
        },
      ],
    },
    'some-low': { severity: 'low', via: [{ name: 'x', url: 'https://github.com/advisories/GHSA-aaaa-1111-bbbb' }] },
  },
};

test('collectAdvisoryIds only keeps advisories at or above high', () => {
  const ids = collectAdvisoryIds(REPORT);
  assert.deepEqual([...ids.keys()], ['GHSA-fc5q-39xc-vjpf']);
  assert.ok(ids.get('GHSA-fc5q-39xc-vjpf').has('picomatch'));
});

test('unallowedIds blocks unlisted and expired advisories, passes valid ones', () => {
  const ids = new Map([
    ['GHSA-fc5q-39xc-vjpf', new Set(['picomatch'])],
    ['GHSA-new1-2222-3333', new Set(['newpkg'])],
  ]);
  const dir = mkdtempSync(join(tmpdir(), 'allowlist-'));
  const file = join(dir, 'allowlist.json');
  writeFileSync(
    file,
    JSON.stringify({
      advisories: [
        { id: 'GHSA-fc5q-39xc-vjpf', package: 'picomatch', expires: '2999-01-01' },
        { id: 'GHSA-old1-2222-3333', package: 'oldpkg', expires: '2000-01-01' },
      ],
    }),
  );
  const allowlist = loadAllowlist(file);
  const blocked = unallowedIds(ids, allowlist);
  assert.equal(blocked.length, 1);
  assert.equal(blocked[0].id, 'GHSA-new1-2222-3333');
  // Expired entries fail closed too
  const expired = unallowedIds(new Map([['GHSA-old1-2222-3333', new Set(['oldpkg'])]]), allowlist);
  assert.equal(expired.length, 1);
  assert.match(expired[0].reason, /expired/);
});

test('repo allowlist covers the known picomatch advisory', async () => {
  const { readFileSync } = await import('node:fs');
  const { dirname } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const allowlist = loadAllowlist(join(repoRoot, 'scripts/ci/audit-allowlist.json'));
  const blocked = unallowedIds(new Map([['GHSA-fc5q-39xc-vjpf', new Set(['picomatch'])]]), allowlist);
  assert.equal(blocked.length, 0);
});
