import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { ISSUE_LABEL } from '../../scripts/ci/failure-classes.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (file) => readFileSync(path.join(root, file), 'utf8');
const DEFAULT_LABELS = [
  'bug',
  'documentation',
  'duplicate',
  'enhancement',
  'good first issue',
  'help wanted',
  'invalid',
  'question',
  'wontfix',
];

const labels = JSON.parse(read('.github/labels.json'));
const known = new Set([...DEFAULT_LABELS, ...labels.map((l) => l.name)]);

test('declared labels are unique, valid and never redefine the existing vocabulary', () => {
  assert.equal(new Set(labels.map((l) => l.name)).size, labels.length);
  for (const label of labels) {
    assert.match(label.color, /^[0-9A-F]{6}$/, label.name);
    assert.ok(label.description.length > 0 && label.description.length <= 100, label.name);
    assert.ok(!DEFAULT_LABELS.includes(label.name), `${label.name} is an existing label`);
  }
  for (const p of ['P0', 'P1', 'P2', 'P3']) assert.ok(known.has(`priority:${p}`));
  assert.ok(labels.some((l) => l.name.startsWith('area:')));
});

test('the ledger label matches the declared label', () => {
  const declared = labels.find((l) => l.name === ISSUE_LABEL);
  assert.ok(declared, 'ledger label must be declared');
  const ledger = read('.github/workflows/ci-failure-ledger.yml');
  assert.match(ledger, new RegExp(`--color ${declared.color} `));
  assert.ok(ledger.includes(`--description "${declared.description}"`));
});

test('label sync only creates or updates labels', () => {
  const workflow = read('.github/workflows/labels.yml');
  assert.match(workflow, /gh label create "\$name"[^\n]*--force/);
  assert.doesNotMatch(workflow, /gh label (delete|edit)/);
  assert.match(workflow, /persist-credentials: false/);
});

test('issue forms and Dependabot use only known labels', () => {
  const used = [];
  for (const form of ['bug.yml', 'feature.yml']) {
    const match = read(`.github/ISSUE_TEMPLATE/${form}`).match(/^labels: \[(.*)\]$/m);
    assert.ok(match, form);
    used.push(...match[1].split(',').map((s) => s.trim()));
  }
  const dependabot = read('.github/dependabot.yml');
  for (const m of dependabot.matchAll(/^\s+labels: \[(.*)\]$/gm))
    used.push(...m[1].split(',').map((s) => s.trim()));
  for (const name of used) assert.ok(known.has(name), `unknown label ${name}`);
});

test('Dependabot covers every lockfile root except the vendored upstream', () => {
  const dependabot = read('.github/dependabot.yml');
  const dirs = [...dependabot.matchAll(/directory: (\S+)/g)].map((m) => m[1]);
  for (const dir of ['/', '/packages/mcp-cloudflare', '/integrations/chatgpt-sites-commander']) {
    assert.ok(dirs.includes(dir), dir);
    assert.ok(existsSync(path.join(root, dir, 'package-lock.json')), dir);
  }
  assert.ok(!dirs.some((dir) => dir.includes('vendor')));
  assert.match(dependabot, /package-ecosystem: cargo/);
  assert.match(dependabot, /package-ecosystem: github-actions/);
});

test('devcontainer pins the runtime the repository requires', () => {
  const devcontainer = JSON.parse(read('.devcontainer/devcontainer.json'));
  const features = devcontainer.features;
  const rust = read('rust-toolchain.toml').match(/^channel = "(.+)"$/m)[1];
  const node = JSON.parse(read('package.json')).engines.node.replace(/^>=/, '');
  assert.equal(features['ghcr.io/devcontainers/features/rust:1'].version, rust);
  assert.equal(features['ghcr.io/devcontainers/features/node:1'].version, node);
  assert.equal(devcontainer.forwardPorts, undefined);
});

test('CodeFactor rates the Sites integration', () => {
  assert.match(read('.codefactor.yml'), /- "integrations\/\*\*"/);
});
