import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const workflow = readFileSync(path.join(root, '.github/workflows/ci-failure-ledger.yml'), 'utf8');

test('failure ledger binds jobs to attempt and preserves large blobs', () => {
  assert.match(workflow, /\/attempts\/\$\{RUN_ATTEMPT\}\/jobs/);
  assert.match(workflow, /\/git\/blobs\/\$\{sha\}/);
  assert.match(workflow, /git hash-object ledger\/ledger\.jsonl/);
  assert.match(workflow, /remote_sha=.*--jq \.sha/);
  assert.doesNotMatch(workflow, /contents\/ci-failures\/ledger\.jsonl.*--jq \.content/);
});

test('recurring issues are reconciled after partial publication or retry', () => {
  assert.match(workflow, /jq -r '\.recurring\[\]' ledger\/classes\.json > recurring\.txt/);
  assert.match(workflow, /--state all --search "\$title"/);
  assert.match(workflow, /jq -e --arg title "\$title"/);
  assert.match(workflow, /done < recurring\.txt/);
  assert.doesNotMatch(workflow, /steps\.record\.outputs\.newly_recurring/);
});

test('all multiline workflow shell steps parse with bash -n', () => {
  const scripts = [];
  let current = null;
  for (const line of workflow.split('\n')) {
    if (line === '        run: |') {
      if (current !== null) scripts.push(current.join('\n'));
      current = [];
    } else if (current !== null && (line.startsWith('          ') || line === '')) {
      current.push(line.startsWith('          ') ? line.slice(10) : '');
    } else if (current !== null) {
      scripts.push(current.join('\n'));
      current = null;
    }
  }
  if (current !== null) scripts.push(current.join('\n'));
  assert.ok(scripts.length >= 3, 'expected classify, publish and issue shell steps');
  for (const [index, source] of scripts.entries()) {
    const check = spawnSync('bash', ['-n'], { input: source, encoding: 'utf8' });
    assert.equal(check.status, 0, `shell step ${index + 1}: ${check.stderr}`);
  }
});
