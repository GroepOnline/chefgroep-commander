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
  const out = Object.create(null);
  const duplicates = new Set();
  for (const line of String(text).split('\n')) {
    const m = line.match(/^METRIC (\w+)=(.+)$/);
    if (!m) continue;
    if (Object.hasOwn(out, m[1])) duplicates.add(m[1]);
    const n = Number(m[2]);
    out[m[1]] = Number.isFinite(n) ? n : m[2];
  }
  return { values: out, duplicates: [...duplicates] };
}

const checks = run('.auto/checks.sh');
function resultError(result) {
  if (result.error) return result.error.message;
  if (result.signal) return `terminated by ${result.signal}`;
  if (result.status !== 0) return `exited with status ${result.status}`;
  return null;
}

function fail(message, result) {
  if (result) {
    process.stderr.write(result.stdout || '');
    process.stderr.write(result.stderr || '');
  }
  process.stdout.write(`${JSON.stringify({ error: message, checks_passed: 0 })}\n`);
  process.exitCode = 1;
}

const checksError = resultError(checks);
if (checksError) {
  fail(`checks failed: ${checksError}`, checks);
} else {
  const measure = run('.auto/measure.sh');
  const measureError = resultError(measure);
  if (measureError) {
    fail(`measurement failed: ${measureError}`, measure);
  } else {
    const { values: metrics, duplicates } = parseMetrics(measure.stdout || '');
    const required = [
      'search_ms',
      'hits',
      'files_visited',
      'dirs_visited',
      'min_ms',
      'p95_ms',
      'inner_runs',
      'corpus_files',
      'corpus_lines',
      'corpus_bytes',
    ];
    const missing = required.filter((name) => !Object.hasOwn(metrics, name));
    const invalid = required.filter(
      (name) =>
        typeof metrics[name] !== 'number' || !Number.isFinite(metrics[name]) || metrics[name] < 0
    );
    const expected = {
      hits: 200,
      files_visited: 1600,
      dirs_visited: 41,
      inner_runs: 9,
      corpus_files: 1600,
      corpus_lines: 128000,
      corpus_bytes: 7259400,
    };
    const drift = Object.entries(expected)
      .filter(([name, value]) => Object.hasOwn(metrics, name) && metrics[name] !== value)
      .map(([name, value]) => `${name} expected ${value} got ${metrics[name]}`);
    const nonpositive = ['search_ms', 'hits', 'files_visited', 'dirs_visited'].filter(
      (name) => Object.hasOwn(metrics, name) && metrics[name] <= 0
    );
    if (
      duplicates.length ||
      missing.length ||
      invalid.length ||
      drift.length ||
      nonpositive.length
    ) {
      const details = [
        duplicates.length ? `duplicate metrics: ${duplicates.join(', ')}` : '',
        missing.length ? `missing metrics: ${missing.join(', ')}` : '',
        invalid.length ? `invalid metrics: ${invalid.join(', ')}` : '',
        drift.length ? `workload drift: ${drift.join(', ')}` : '',
        nonpositive.length ? `metrics must be positive: ${nonpositive.join(', ')}` : '',
      ]
        .filter(Boolean)
        .join('; ');
      fail(`invalid measurement output: ${details}`, measure);
    } else {
      process.stdout.write(`${JSON.stringify({ ...metrics, checks_passed: 1 })}\n`);
    }
  }
}
