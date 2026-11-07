#!/usr/bin/env node
// Runs inside pre-commit, after Git has prepared the actual (possibly temporary)
// index for -a, --include, --only and pathspec commits. No shell parsing needed.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BASELINE,
  RECONCILE_SKILL,
  RECONCILE_INPUTS,
  gitOutput,
  readSource,
  isBenchmarkInput,
  benchmarkFingerprint,
  fingerprintPaths,
  assertCompleteBaseline,
} from './commanderd-evidence.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function checkCommanderdStaging(root) {
  const changed = gitOutput(root, ['diff', '--cached', '--no-renames', '--name-only', '-z'])
    .split('\0')
    .filter(Boolean);
  if (changed.some(isBenchmarkInput) || changed.includes(BASELINE)) {
    const report = JSON.parse(readSource(root, BASELINE, true).toString('utf8'));
    assertCompleteBaseline(report);
    if (report.source.sha256 !== benchmarkFingerprint(root, true)) {
      throw new Error(
        'native baseline does not describe this commit index; run npm run bench:commanderd -- --write benchmarks/commanderd-baseline.json on the fleet and stage the result'
      );
    }
  }
  if (
    changed.some((name) => RECONCILE_INPUTS.includes(name)) ||
    changed.includes(RECONCILE_SKILL)
  ) {
    const skill = readSource(root, RECONCILE_SKILL, true).toString('utf8');
    const source = /`source_sha256: ([a-f0-9]{64})`/.exec(skill)?.[1];
    if (source !== fingerprintPaths(root, RECONCILE_INPUTS, true)) {
      throw new Error(
        'reconcile verification is stale for this commit index; run npm run check:reconcile on the fleet, update source_sha256 in the skill, and stage it'
      );
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    checkCommanderdStaging(ROOT);
    process.stderr.write('commanderd staging contract: evidence matches the commit index\n');
  } catch (error) {
    process.stderr.write(`commanderd staging contract failed closed: ${error.message}\n`);
    process.exitCode = 1;
  }
}
