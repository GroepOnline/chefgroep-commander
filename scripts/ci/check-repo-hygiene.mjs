#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');

export const MAX_BLOB_BYTES = 350 * 1024; // 350 KiB

export const FORBIDDEN_DIR_PREFIXES = Object.freeze([
  'scratch/',
  'tmp/',
  '.tmp/',
  '.scratch/',
  'review-artifacts/',
  '.review-artifacts/',
]);

export function checkRepoHygiene(root = ROOT) {
  const tracked = execFileSync('git', ['ls-files'], { cwd: root, encoding: 'utf8' })
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

  const violations = [];

  for (const rel of tracked) {
    for (const prefix of FORBIDDEN_DIR_PREFIXES) {
      if (rel.startsWith(prefix)) {
        violations.push(`forbidden scratch/review path: ${rel}`);
      }
    }

    const full = path.join(root, rel);
    let stat;
    try {
      stat = fs.lstatSync(full);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink() || !stat.isFile()) continue;

    if (stat.size === 0) {
      violations.push(`0-byte tracked file: ${rel}`);
    } else if (stat.size > MAX_BLOB_BYTES) {
      const kib = (stat.size / 1024).toFixed(1);
      violations.push(
        `oversized tracked blob (${kib} KiB > ${MAX_BLOB_BYTES / 1024} KiB cap): ${rel}`
      );
    }
  }

  return { ok: violations.length === 0, checked: tracked.length, violations };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = checkRepoHygiene();
  if (!result.ok) {
    for (const v of result.violations) {
      process.stderr.write(`repo-hygiene: ${v}\n`);
    }
    process.stderr.write(
      `repo-hygiene: failed with ${result.violations.length} violation(s) across ${result.checked} tracked files\n`
    );
    process.exit(1);
  }
  process.stdout.write(
    `repo-hygiene: ok (${result.checked} tracked files checked; cap=${MAX_BLOB_BYTES / 1024} KiB)\n`
  );
}
