import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  collectAdvisoryIds,
  hasUnreadableHighAdvisory,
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
    'some-low': {
      severity: 'low',
      via: [{ name: 'x', url: 'https://github.com/advisories/GHSA-aaaa-1111-bbbb' }],
    },
  },
};

test('collectAdvisoryIds only keeps advisories at or above high', () => {
  const ids = collectAdvisoryIds(REPORT);
  assert.deepEqual([...ids.keys()], ['GHSA-fc5q-39xc-vjpf']);
  const info = ids.get('GHSA-fc5q-39xc-vjpf');
  assert.ok(info.packages.has('picomatch'));
  assert.equal(info.severity, 'high');
});

test('collectAdvisoryIds prefers the advisory severity over the vulnerability severity', () => {
  const report = {
    vulnerabilities: {
      pkg: {
        severity: 'critical', // bumped by a second, unlisted advisory
        via: [
          {
            name: 'pkg',
            url: 'https://github.com/advisories/GHSA-aaaa-1111-bbbb',
            severity: 'high',
          },
          {
            name: 'pkg',
            url: 'https://github.com/advisories/GHSA-cccc-3333-dddd',
            severity: 'critical',
          },
        ],
      },
    },
  };
  const ids = collectAdvisoryIds(report);
  assert.equal(ids.get('GHSA-aaaa-1111-bbbb').severity, 'high');
  assert.equal(ids.get('GHSA-cccc-3333-dddd').severity, 'critical');
});

test('collectAdvisoryIds keeps non-GHSA source ids as blockers', () => {
  const report = {
    vulnerabilities: {
      pkg: {
        severity: 'high',
        via: [{ source: 1103618, name: 'pkg' }], // numeric npm source, no URL
      },
    },
  };
  const ids = collectAdvisoryIds(report);
  assert.deepEqual([...ids.keys()], ['1103618']);
  const blocked = unallowedIds(ids, new Map());
  assert.equal(blocked.length, 1);
  assert.match(blocked[0].reason, /not allowlisted/);
});

test('collectAdvisoryIds fails closed on an unrecognised severity', () => {
  const report = {
    vulnerabilities: {
      pkg: {
        severity: 'unexpected-string',
        via: [{ name: 'pkg', url: 'https://github.com/advisories/GHSA-aaaa-1111-bbbb' }],
      },
    },
  };
  const ids = collectAdvisoryIds(report);
  assert.equal(ids.get('GHSA-aaaa-1111-bbbb').severity, 'critical');
});

test('hasUnreadableHighAdvisory flags unreadable high+ and unknown severities only', () => {
  assert.equal(hasUnreadableHighAdvisory(REPORT), false);
  assert.equal(
    hasUnreadableHighAdvisory({
      vulnerabilities: { x: { severity: 'low', via: [{ name: 'x' }] } },
    }),
    false
  );
  assert.equal(
    hasUnreadableHighAdvisory({
      vulnerabilities: { x: { severity: 'unexpected', via: [] } },
    }),
    true
  );
  assert.equal(hasUnreadableHighAdvisory({ vulnerabilities: {} }), false);
});

test('unreadable advisories block even alongside readable advisories', () => {
  for (const via of [[], [{ name: 'unknown' }], [null], ['missing'], [{ url: 42 }]]) {
    const report = structuredClone(REPORT);
    report.vulnerabilities.unknown = { severity: 'high', via };
    assert.ok(collectAdvisoryIds(report).size > 0);
    assert.equal(hasUnreadableHighAdvisory(report), true);
  }
  const report = structuredClone(REPORT);
  report.vulnerabilities.picomatch.via.push({ name: 'picomatch' });
  assert.equal(hasUnreadableHighAdvisory(report), true);
});

test('cyclic advisory references fail closed', () => {
  assert.equal(
    hasUnreadableHighAdvisory({
      vulnerabilities: {
        a: { severity: 'high', via: ['b'] },
        b: { severity: 'high', via: ['a'] },
      },
    }),
    true
  );
});

test('CLI rejects mixed readable and unreadable reports without rejecting clean reports', () => {
  const mixed = structuredClone(REPORT);
  mixed.vulnerabilities.unknown = { severity: 'critical', via: [{ name: 'unknown' }] };
  for (const [report, status] of [
    [{ vulnerabilities: {} }, 0],
    [REPORT, 0],
    [mixed, 2],
    [{ error: { code: 'EAUDIT' } }, 2],
  ]) {
    const dir = mkdtempSync(join(tmpdir(), 'audit-cli-'));
    writeFileSync(
      join(dir, 'npm'),
      `#!${process.execPath}\nprocess.stdout.write(${JSON.stringify(JSON.stringify(report))});\n`,
      { mode: 0o755 }
    );
    const result = spawnSync(
      process.execPath,
      [fileURLToPath(new URL('../../scripts/ci/npm-audit-check.mjs', import.meta.url))],
      {
        cwd: dir,
        env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}` },
        encoding: 'utf8',
      }
    );
    assert.equal(result.status, status, result.stderr);
    if (report === mixed) assert.match(result.stderr, /no readable id/);
  }
});

test('unallowedIds blocks unlisted and expired advisories, passes valid ones', () => {
  const ids = new Map([
    ['GHSA-fc5q-39xc-vjpf', { packages: new Set(['picomatch']), severity: 'high' }],
    ['GHSA-new1-2222-3333', { packages: new Set(['newpkg']), severity: 'high' }],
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
    })
  );
  const allowlist = loadAllowlist(file);
  const blocked = unallowedIds(ids, allowlist);
  assert.equal(blocked.length, 1);
  assert.equal(blocked[0].id, 'GHSA-new1-2222-3333');
  // Expired entries fail closed too
  const expired = unallowedIds(
    new Map([['GHSA-old1-2222-3333', { packages: new Set(['oldpkg']), severity: 'high' }]]),
    allowlist
  );
  assert.equal(expired.length, 1);
  assert.match(expired[0].reason, /expired/);
});

test('allowlist expiry requires a real calendar date', () => {
  const dir = mkdtempSync(join(tmpdir(), 'allowlist-calendar-'));
  const file = join(dir, 'allowlist.json');
  const cases = [
    ['2999-01-01', false],
    ['2996-02-29', false],
    ['2400-02-29', false],
    ['2999-02-29', true],
    ['2100-02-29', true],
    ['2999-04-31', true],
    ['2999-00-01', true],
    ['2999-13-01', true],
    ['2999-12-32', true],
    ['2999-01-00', true],
    ['2999-1-01', true],
    ['', true],
    [null, true],
    [undefined, true],
    [29990101, true],
    ['2000-02-29', true],
  ];
  writeFileSync(
    file,
    JSON.stringify({
      advisories: cases.map(([expires], index) => ({
        id: String(index),
        package: 'pkg',
        expires,
      })),
    })
  );
  const entries = loadAllowlist(file);
  cases.forEach(([expires, expired], index) => {
    assert.equal(entries.get(String(index)).expired, expired, String(expires));
  });
});

test('unallowedIds enforces the allowlisted severity ceiling', () => {
  const dir = mkdtempSync(join(tmpdir(), 'allowlist-sev-'));
  const file = join(dir, 'allowlist.json');
  writeFileSync(
    file,
    JSON.stringify({
      advisories: [
        { id: 'GHSA-sev1-2222-3333', package: 'pkg', severity: 'high', expires: '2999-01-01' },
      ],
    })
  );
  const allowlist = loadAllowlist(file);
  const entry = (severity) =>
    new Map([['GHSA-sev1-2222-3333', { packages: new Set(['pkg']), severity }]]);
  // At or below the approved ceiling the exception still applies.
  assert.equal(unallowedIds(entry('high'), allowlist).length, 0);
  assert.equal(unallowedIds(entry('moderate'), allowlist).length, 0);
  // Re-rated above the approved severity: the advisory must block again.
  const blocked = unallowedIds(entry('critical'), allowlist);
  assert.equal(blocked.length, 1);
  assert.match(blocked[0].reason, /severity critical exceeds allowlisted high/);
  // A missing report severity cannot prove it sits within the ceiling.
  const unknown = unallowedIds(
    new Map([['GHSA-sev1-2222-3333', { packages: new Set(['pkg']) }]]),
    allowlist
  );
  assert.equal(unknown.length, 1);
});

test('repo allowlist covers the known picomatch advisory', async () => {
  const { readFileSync } = await import('node:fs');
  const { dirname } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
  const allowlist = loadAllowlist(join(repoRoot, 'scripts/ci/audit-allowlist.json'));
  const blocked = unallowedIds(
    new Map([['GHSA-fc5q-39xc-vjpf', { packages: new Set(['picomatch']), severity: 'high' }]]),
    allowlist
  );
  assert.equal(blocked.length, 0);
});
