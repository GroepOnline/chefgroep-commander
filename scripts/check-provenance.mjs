#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'upstream.lock.json'), 'utf8'));
const license = fs.readFileSync(path.join(ROOT, 'LICENSES/DesktopCommanderMCP-MIT.txt'), 'utf8');
const vendorLicense = fs.readFileSync(
  path.join(ROOT, 'vendor/upstream-desktop-commander/LICENSE'),
  'utf8',
);
const provenance = fs.readFileSync(
  path.join(ROOT, 'vendor/upstream-desktop-commander/PROVENANCE.txt'),
  'utf8',
);

const sha = lock.primary_donor.commit;
if (!/^[a-f0-9]{40}$/.test(sha)) {
  console.error('invalid commit sha');
  process.exit(1);
}
if (!license.includes('Eduard Ruzga')) {
  console.error('upstream MIT notice missing copyright');
  process.exit(1);
}
if (!vendorLicense.includes('MIT License')) {
  console.error('vendor LICENSE missing');
  process.exit(1);
}
if (!provenance.includes(sha)) {
  console.error('PROVENANCE.txt does not contain pinned SHA');
  process.exit(1);
}
if (lock.primary_donor.npm_git_head !== sha) {
  console.error('npm gitHead does not match git tag SHA');
  process.exit(1);
}
console.log(`provenance ok ${sha}`);
