import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const workflow = fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8');
const artifactWorkflow = fs.readFileSync(
  path.join(ROOT, '.github/workflows/release-artifact.yml'),
  'utf8',
);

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

test('CI exposes independent quality, Node and native gates behind one merge-gate', () => {
  assert.deepEqual(topLevelJobIds(workflow), ['quality', 'node-tests', 'node-compat', 'native', 'security', 'artifact-smoke', 'merge-gate']);

  const gate = jobBlock(workflow, 'merge-gate');
  assert.match(gate, /^    name: merge-gate\s*$/m);
  assert.match(gate, /^    if: always\(\)\s*$/m);
  assert.match(gate, /^    needs: \[quality, node-tests, node-compat, native, security, artifact-smoke\]\s*$/m);
  for (const name of ['QUALITY_RESULT', 'NODE_RESULT', 'NODE_COMPAT_RESULT', 'NATIVE_RESULT', 'SECURITY_RESULT', 'ARTIFACT_RESULT']) {
    assert.match(gate, new RegExp(`${name}:`));
  }
});

test('CI runs canonical quality, full test and Rust verification commands', () => {
  assert.match(workflow, /run: npm run lint/);
  assert.match(workflow, /run: npm test/);
  assert.match(workflow, /git diff --check \"\$BASE_SHA\" \"\$HEAD_SHA\"/);
  assert.match(workflow, /scripts\/ci\/install-ci-tool\.sh actionlint/);
  assert.match(workflow, /actionlint .*\.github\/workflows\/\*\.yml/);
  assert.match(workflow, /shellcheck --severity=warning -x/);
  assert.match(workflow, /rustup\" toolchain list \| grep -F '1\.98\.0-'/);
  assert.match(workflow, /printf '%s\\n' \"\$HOME\/\.cargo\/bin\" >> \"\$GITHUB_PATH\"/);
  assert.match(workflow, /cargo fmt --all -- --check/);
  assert.match(workflow, /cargo clippy --workspace --all-targets --locked -- -D warnings/);
  assert.match(workflow, /cargo test --workspace --locked/);
  assert.match(workflow, /scripts\/ci\/install-ci-tool\.sh gitleaks zizmor/);
  assert.match(workflow, /gitleaks dir \./);
  assert.match(workflow, /zizmor --no-online-audits/);
  assert.match(workflow, /npm audit --audit-level=high/);
  assert.match(workflow, /scripts\/build-native-release-artifact\.sh/);
  assert.match(workflow, /--require-native/);
  assert.match(workflow, /node-compat:/);
  assert.match(workflow, /node-version: '22\.13\.0'/);
  assert.match(workflow, /node scripts\/ci\/native-gateway-smoke\.mjs \"\$COMMANDERD\"/);
});

test('first-party workflows pin third-party actions to immutable commits', () => {
  for (const source of [workflow, artifactWorkflow]) {
    const uses = [...source.matchAll(/^\s*- uses:\s+([^\s#]+)\s*$/gm)].map((match) => match[1]);
    assert.ok(uses.length > 0);
    for (const action of uses) {
      assert.match(action, /^[^@]+@[0-9a-f]{40}$/);
    }
  }
});

test('node compatibility gate proves the SQLite FTS5 capability Commander requires', () => {
  const compat = jobBlock(workflow, 'node-compat');
  assert.match(compat, /CREATE VIRTUAL TABLE .* USING fts5/);
  assert.match(compat, /FTS5_OK/);
});

test('CI validates pull requests without unsafe trigger or credential persistence', () => {
  assert.match(workflow, /^  pull_request:\s*$/m);
  assert.doesNotMatch(workflow, /pull_request_target/);
  assert.match(workflow, /^permissions:\n  contents: read\s*$/m);
  assert.doesNotMatch(workflow, /persist-credentials:\s*true/);
  assert.doesNotMatch(workflow, /^\s+cache:\s*npm\s*$/m);

  const push = workflow.match(/^  push:\n([\s\S]*?)(?=^  pull_request:)/m)?.[1] ?? '';
  assert.match(push, /^    branches: \[main\]\s*$/m);
  assert.doesNotMatch(push, /joep12\//);
});
