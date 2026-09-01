import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const workflow = fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8');

function topLevelJobIds(source) {
  const jobs = source.match(/^jobs:\n([\s\S]*)$/m)?.[1] ?? '';
  return [...jobs.matchAll(/^  ([a-z0-9][a-z0-9-]*):\s*$/gm)].map((match) => match[1]);
}

function jobBlock(source, id) {
  const jobs = source.slice(source.indexOf('jobs:'));
  const start = jobs.search(new RegExp(`^  ${id}:\\s*$`, 'm'));
  if (start < 0) return '';
  const bodyStart = jobs.indexOf('\n', start) + 1;
  const remainder = jobs.slice(bodyStart);
  const nextJob = remainder.search(/^  [a-z0-9][a-z0-9-]*:\s*$/m);
  return jobs.slice(start, nextJob < 0 ? jobs.length : bodyStart + nextJob);
}

test('CI exposes one fail-closed merge-gate aggregating every mandatory job', () => {
  const jobIds = topLevelJobIds(workflow);
  assert.deepEqual(jobIds, ['baseline', 'node-compat', 'merge-gate']);

  const gate = jobBlock(workflow, 'merge-gate');
  assert.equal((workflow.match(/^  merge-gate:\s*$/gm) ?? []).length, 1);
  assert.match(gate, /^    name: merge-gate\s*$/m);
  assert.match(gate, /^    if: always\(\)\s*$/m);
  assert.match(gate, /^    needs: \[baseline, node-compat\]\s*$/m);
  assert.match(gate, /BASELINE_RESULT: \$\{\{ needs\.baseline\.result \}\}/);
  assert.match(gate, /NODE_COMPAT_RESULT: \$\{\{ needs\.node-compat\.result \}\}/);
  assert.match(gate, /\[ \"\$BASELINE_RESULT\" != \"success\" \]/);
  assert.match(gate, /\[ \"\$NODE_COMPAT_RESULT\" != \"success\" \]/);
});

test('CI validates pull requests without a duplicate joep12 push trigger', () => {
  assert.match(workflow, /^  pull_request:\s*$/m);

  const push = workflow.match(/^  push:\n([\s\S]*?)(?=^  pull_request:)/m)?.[1] ?? '';
  assert.match(push, /^    branches: \[main\]\s*$/m);
  assert.doesNotMatch(push, /joep12\//);
});

test('CI exposes the required node-compat context with Node 22 and FTS5', () => {
  const compat = jobBlock(workflow, 'node-compat');
  assert.match(compat, /node-version: '22\.22\.1'/);
  assert.match(compat, /CREATE VIRTUAL TABLE commander_fts5_probe USING fts5\(content\)/);
  assert.match(compat, /npm test/);
});
