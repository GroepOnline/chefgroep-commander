#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [manifestPath, notesPath, tag, rollback] = process.argv.slice(2);
if (!manifestPath || !notesPath || !tag) {
  console.error('usage: write-release-notes.mjs MANIFEST NOTES TAG [ROLLBACK]');
  process.exit(2);
}
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'upstream.lock.json'), 'utf8'));
const donor = `${lock.primary_donor.tag} ${lock.primary_donor.commit}`;
const body = [
  `Immutable native artifact for ChefGroep Commander ${tag}.`,
  '',
  `- Source SHA: ${manifest.git_sha}`,
  `- Git tree: ${manifest.git_tree || ''}`,
  `- Native target: ${manifest.native_target || ''}`,
  `- rustc: ${manifest.rustc_version || ''}`,
  `- Donor pin: ${donor}`,
  `- Rollback target: ${rollback || 'none'}`,
  '',
  'Canary-to-stable promotion must reuse this artifact. Do not rebuild between stages. See docs/RELEASE.md.',
  '',
].join('\n');
fs.writeFileSync(notesPath, body);
