// Observe the existing CLI execution, never invoke run() or alter test outcomes.
import path from 'node:path';

export const SUMMARY_METRIC = 'node-test-file-summary-duration';
const COUNTS = ['tests', 'suites', 'passed', 'failed', 'cancelled', 'skipped', 'todo', 'topLevel'];
const safePath = (file) => typeof file === 'string' &&
  /^(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+$/.test(file);
const finite = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const line = (record) => `${JSON.stringify(record)}\n`;

export default async function* timingEvents(source) {
  yield line({
    type: 'header', schema_version: 1, metric: SUMMARY_METRIC,
    node_version: process.version, root: process.cwd(),
  });
  for await (const event of source) {
    if (event.type === 'test:summary') {
      const { file, success, counts, duration_ms } = event.data;
      // Do not persist titles, stdout/stderr, error objects or arbitrary events.
      yield line({
        type: 'summary', file: file ?? null, success, duration_ms,
        counts: Object.fromEntries(COUNTS.map((key) => [key, counts[key]])),
      });
    }
  }
  // A partial/errored stream never receives this marker. Success is separate.
  yield line({ type: 'complete' });
}

function validateSummary(summary) {
  if (!summary || summary.success !== true || !finite(summary.duration_ms) ||
      !COUNTS.every((key) => Number.isSafeInteger(summary.counts?.[key]) && summary.counts[key] >= 0) ||
      summary.counts.failed !== 0 || summary.counts.cancelled !== 0) {
    throw new Error('invalid or unsuccessful native test summary');
  }
}

// Also used by the offline planner: schema 2 must never masquerade as testcase sums.
export function validateSummaryTiming(timing) {
  if (timing?.schema_version !== 2 || timing.metric !== SUMMARY_METRIC ||
      timing.complete !== true || !/^v[0-9]+\.[0-9]+\.[0-9]+$/.test(timing.node_version ?? '') ||
      timing.global_summary?.file !== null || !Array.isArray(timing.by_file) || !timing.by_file.length) {
    throw new Error('expected complete schema_version 2 native summary timing');
  }
  validateSummary(timing.global_summary);
  const seen = new Set();
  const totals = Object.fromEntries(COUNTS.map((key) => [key, 0]));
  let seconds = 0;
  for (const row of timing.by_file) {
    validateSummary(row);
    if (!safePath(row.file) || seen.has(row.file)) throw new Error('unsafe or duplicate summary file');
    seen.add(row.file);
    if (!finite(row.seconds) || row.seconds !== row.duration_ms / 1000) {
      throw new Error('invalid native summary seconds');
    }
    seconds += row.seconds;
    for (const key of COUNTS) {
      totals[key] += row.counts[key];
      if (!Number.isSafeInteger(totals[key])) throw new Error('summary count overflow');
    }
  }
  if (!finite(seconds) || timing.files !== seen.size || timing.tests !== totals.tests ||
      !COUNTS.every((key) => totals[key] === timing.global_summary.counts[key])) {
    throw new Error('inconsistent native summary totals');
  }
}

export function summaryFromEvents(source, inventory) {
  if (typeof source !== 'string' || !source.endsWith('\n')) {
    throw new Error('truncated native summary stream');
  }
  const records = source.slice(0, -1).split('\n').map((entry) => JSON.parse(entry));
  const header = records.shift();
  const end = records.pop();
  if (header?.type !== 'header' || header.schema_version !== 1 || header.metric !== SUMMARY_METRIC ||
      typeof header.root !== 'string' || !path.isAbsolute(header.root) ||
      path.resolve(header.root) !== header.root || end?.type !== 'complete') {
    throw new Error('missing native summary header or complete marker');
  }
  const expected = new Set(inventory);
  if (!expected.size || expected.size !== inventory.length || !inventory.every(safePath)) {
    throw new Error('invalid summary inventory');
  }
  let global;
  const rows = [];
  for (const record of records) {
    if (record?.type !== 'summary' || global) throw new Error('invalid native summary record order');
    if (record.file === null) {
      global = record;
    } else {
      if (typeof record.file !== 'string' || !path.isAbsolute(record.file) ||
          path.resolve(record.file) !== record.file) throw new Error('unsafe native summary path');
      const file = path.relative(header.root, record.file);
      if (!safePath(file) || !expected.has(file)) throw new Error('unknown or unsafe native summary file');
      rows.push({ file, success: record.success, counts: record.counts,
        duration_ms: record.duration_ms, seconds: record.duration_ms / 1000 });
    }
  }
  rows.sort((a, b) => a.file < b.file ? -1 : a.file > b.file ? 1 : 0);
  const timing = {
    schema_version: 2, metric: SUMMARY_METRIC, complete: true, node_version: header.node_version,
    global_summary: global, tests: global?.counts?.tests, files: rows.length, by_file: rows,
  };
  validateSummaryTiming(timing);
  if (rows.length !== expected.size) throw new Error('missing native summary files');
  return timing;
}
