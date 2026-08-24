import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('pinned SHA is 40 hex and matches vendor PROVENANCE + npm gitHead', () => {
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'upstream.lock.json'), 'utf8'));
  assert.equal(lock.primary_donor.tag, 'v0.2.47');
  assert.equal(lock.primary_donor.npm_version, '0.2.47');
  assert.equal(lock.primary_donor.commit, lock.primary_donor.npm_git_head);
  assert.match(lock.primary_donor.commit, /^[a-f0-9]{40}$/);
  const provenance = fs.readFileSync(
    path.join(ROOT, 'vendor/upstream-desktop-commander/PROVENANCE.txt'),
    'utf8',
  );
  assert.match(provenance, new RegExp(lock.primary_donor.commit));
});

test('upstream MIT notice is present and not replaced by a ChefGroep copyright', () => {
  const notice = fs.readFileSync(path.join(ROOT, 'LICENSES/DesktopCommanderMCP-MIT.txt'), 'utf8');
  assert.match(notice, /MIT License/);
  assert.match(notice, /Eduard Ruzga and Desktop Commander Contributors/);
  assert.doesNotMatch(notice, /ChefGroep owns/);
});

test('vendor LICENSE is the donor MIT text', () => {
  const vendor = fs.readFileSync(
    path.join(ROOT, 'vendor/upstream-desktop-commander/LICENSE'),
    'utf8',
  );
  assert.match(vendor, /Copyright \(c\) 2024-2025 Eduard Ruzga/);
});

test('privacy fork is documented as research-only and stale vs 0.2.47', () => {
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'upstream.lock.json'), 'utf8'));
  assert.equal(lock.privacy_research_reference.role, 'research-diff-only');
  assert.match(lock.privacy_research_reference.staleness, /0\.2\.6/);
  assert.equal(lock.privacy_research_reference.head_commit, 'ae0cb827c2e71b6295b3a920a5486d81850d67d9');
});

test('check-provenance script exits 0', () => {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/check-provenance.mjs')], {
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr || r.stdout);
});
