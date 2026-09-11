import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const workflow = fs.readFileSync(path.join(ROOT, '.github/workflows/ci.yml'), 'utf8');
const artifactWorkflow = fs.readFileSync(
  path.join(ROOT, '.github/workflows/release-artifact.yml'),
  'utf8'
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
  assert.deepEqual(topLevelJobIds(workflow), [
    'quality',
    'node-tests',
    'node-compat',
    'native',
    'security',
    'artifact-smoke',
    'merge-gate',
  ]);

  const gate = jobBlock(workflow, 'merge-gate');
  assert.match(gate, /^    name: merge-gate\s*$/m);
  assert.match(gate, /^    if: always\(\)\s*$/m);
  assert.match(
    gate,
    /^    needs: \[quality, node-tests, node-compat, native, security, artifact-smoke\]\s*$/m
  );
  for (const name of [
    'QUALITY_RESULT',
    'NODE_RESULT',
    'NODE_COMPAT_RESULT',
    'NATIVE_RESULT',
    'SECURITY_RESULT',
    'ARTIFACT_RESULT',
  ]) {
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
  assert.match(workflow, /node-version: '22\.22\.1'/);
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

test('checkout stays on extraheader auth so symlink workspaces can fetch', () => {
  // actions/checkout@v5.1.0. v6+ stores the token behind includeIf.gitdir, which
  // does not match when the runner _work directory is a symlink.
  const extraheaderCheckout = 'fbc6f3992d24b796d5a048ff273f7fcc4a7b6c09';
  for (const source of [workflow, artifactWorkflow]) {
    const checkouts = [...source.matchAll(/actions\/checkout@([0-9a-f]{40})/g)].map(
      (match) => match[1]
    );
    assert.ok(checkouts.length > 0);
    for (const sha of checkouts) {
      assert.equal(sha, extraheaderCheckout);
    }
  }
});

test('node compatibility gate proves the SQLite FTS5 capability Commander requires', () => {
  const compat = jobBlock(workflow, 'node-compat');
  assert.match(compat, /CREATE VIRTUAL TABLE .* USING fts5/);
  assert.match(compat, /FTS5_OK/);
});

test('minimum Node compatibility gate matches package and release runtime authority', () => {
  const rootPackage = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(rootPackage.engines.node, '>=22.22.1');

  for (const pkg of [
    'policy',
    'files',
    'audit',
    'jobs',
    'ingress',
    'protocol',
    'ingress-openai-tunnel',
  ]) {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(ROOT, 'packages', pkg, 'package.json'), 'utf8')
    );
    assert.equal(manifest.engines.node, rootPackage.engines.node, `${pkg} Node engine drift`);
  }

  const sourceBuilder = fs.readFileSync(
    path.join(ROOT, 'scripts/build-runtime-from-source.sh'),
    'utf8'
  );
  const releaseBuilder = fs.readFileSync(
    path.join(ROOT, 'scripts/build-release-artifact.sh'),
    'utf8'
  );
  assert.match(sourceBuilder, /\"node_min\": \"22\.22\.1\"/);
  assert.match(releaseBuilder, /node_min: '22\.22\.1'/);
  assert.match(jobBlock(workflow, 'node-compat'), /node-version: '22\.22\.1'/);
});

test('artifact smoke separates untrusted PR and trusted container lanes', () => {
  const smoke = jobBlock(workflow, 'artifact-smoke');
  assert.match(smoke, /artifact-pr/);
  assert.match(smoke, /artifact-builder/);
  assert.match(smoke, /COMMANDER_NATIVE_BUILD_IMAGE: \$\{\{ github\.event_name != 'pull_request'/);
  assert.match(smoke, /COMMANDER_NATIVE_ZIG_TARGET: \$\{\{ github\.event_name == 'pull_request'/);
  assert.match(smoke, /COMMANDER_NATIVE_GLIBC_MAX: '2\.36'/);
  assert.match(smoke, /zig version/);
  assert.match(smoke, /cargo-zigbuild -V/);
});

test('pull-request CI never routes native execution through a generic heavy lane', () => {
  const native = jobBlock(workflow, 'native');
  assert.match(native, /github\.event_name == 'pull_request'.*pr-isolated.*heavy/);
  assert.doesNotMatch(native, /runs-on: \[self-hosted, Linux, X64, heavy\]/);

  const smoke = jobBlock(workflow, 'artifact-smoke');
  assert.match(smoke, /github\.event_name == 'pull_request'.*artifact-pr.*artifact-builder/);
  assert.doesNotMatch(smoke, /runs-on: \[self-hosted, Linux, X64, heavy\]/);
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

test('CodeQL prepares pinned Node before TypeScript extraction', () => {
  const codeql = fs.readFileSync(path.join(ROOT, '.github/workflows/codeql.yml'), 'utf8');
  const setup = codeql.indexOf('uses: actions/setup-node@820762786026740c76f36085b0efc47a31fe5020');
  const initialize = codeql.indexOf('uses: github/codeql-action/init@');
  assert.ok(setup >= 0 && setup < initialize, 'Node must be available before CodeQL extraction');
  assert.match(codeql.slice(setup, initialize), /node-version: '22\.23\.2'/);
});
