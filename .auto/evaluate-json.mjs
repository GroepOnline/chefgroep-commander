#!/usr/bin/env node
/**
 * Immutable measurement harness for ce-optimize node-search-ms.
 * stdout: JSON only. stderr: harness noise.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = {
  ...process.env,
  TMPDIR: process.env.TMPDIR || path.join(process.env.HOME, 'tmp'),
};

function run(script) {
  return spawnSync('bash', [path.join(root, script)], {
    encoding: 'utf8',
    env,
    cwd: root,
  });
}

function parseMetrics(text) {
  const out = {};
  for (const line of String(text).split('\n')) {
    const m = line.match(/^METRIC (\w+)=(.+)$/);
    if (!m) continue;
    const n = Number(m[2]);
    out[m[1]] = Number.isFinite(n) ? n : m[2];
  }
  return out;
}

const checks = run('.auto/checks.sh');
const measure = run('.auto/measure.sh');
const metrics = parseMetrics(`${measure.stdout}\n${measure.stderr}`);

const payload = {
  search_ms: Number(metrics.search_ms) || 99999,
  hits: Number(metrics.hits) || 0,
  checks_passed: checks.status === 0 ? 1 : 0,
  files_visited: Number(metrics.files_visited) || 0,
  dirs_visited: Number(metrics.dirs_visited) || 0,
  min_ms: Number(metrics.min_ms) || 0,
  p95_ms: Number(metrics.p95_ms) || 0,
};

if (checks.status !== 0) {
  process.stderr.write(checks.stdout || '');
  process.stderr.write(checks.stderr || '');
}
if (measure.status !== 0) {
  process.stderr.write(measure.stdout || '');
  process.stderr.write(measure.stderr || '');
}

process.stdout.write(`${JSON.stringify(payload)}\n`);
process.exit(0);
