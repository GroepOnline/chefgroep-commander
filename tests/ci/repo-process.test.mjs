import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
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

test('the ledger creates its label from the declared definition', () => {
  assert.ok(
    labels.some((l) => l.name === ISSUE_LABEL),
    'ledger label must be declared'
  );
  const ledger = read('.github/workflows/ci-failure-ledger.yml');
  assert.match(ledger, new RegExp(`ISSUE_LABEL: ${ISSUE_LABEL}\\n`));
  assert.match(
    ledger,
    /select\(\.name == \$name\) \| \[\.color, \.description\] \| @tsv' \.github\/labels\.json/
  );
});

test('label sync only creates or updates labels', () => {
  const workflow = read('.github/workflows/labels.yml');
  assert.match(workflow, /gh label create "\$name"[^\n]*--force/);
  assert.doesNotMatch(workflow, /gh label (delete|edit)/);
  assert.match(workflow, /persist-credentials: false/);
});

const dependabot = parse(read('.github/dependabot.yml'));

test('issue forms and Dependabot use only known labels', () => {
  const used = ['bug.yml', 'feature.yml'].flatMap(
    (form) => parse(read(`.github/ISSUE_TEMPLATE/${form}`)).labels
  );
  used.push(...dependabot.updates.flatMap((u) => u.labels ?? []));
  for (const name of used) assert.ok(known.has(name), `unknown label ${name}`);
});

test('Dependabot covers every lockfile root except the vendored upstream', () => {
  const dirs = dependabot.updates.flatMap((u) => {
    if (Array.isArray(u.directories)) {
      assert.ok(u.directories.length > 0, `${u['package-ecosystem']} directories must not be empty`);
      return u.directories;
    }
    return [u.directory];
  });
  for (const dir of dirs) {
    assert.equal(typeof dir, 'string', 'every Dependabot update must declare directory or directories');
    assert.ok(dir.length > 0, 'Dependabot directory must not be empty');
  }
  for (const dir of ['/', '/packages/mcp-cloudflare', '/integrations/chatgpt-sites-commander']) {
    assert.ok(dirs.includes(dir), dir);
    assert.ok(existsSync(path.join(root, dir, 'package-lock.json')), dir);
  }
  for (const dir of ['/deploy/container', '/deploy/daytona']) {
    assert.ok(dirs.includes(dir), dir);
    assert.ok(existsSync(path.join(root, dir, 'Dockerfile')), dir);
  }
  assert.ok(!dirs.some((dir) => dir.includes('vendor')));
  const ecosystems = new Set(dependabot.updates.map((u) => u['package-ecosystem']));
  for (const eco of ['npm', 'cargo', 'github-actions', 'docker']) {
    assert.ok(ecosystems.has(eco), eco);
  }
});

test('devcontainer pins the runtime the repository requires', () => {
  const devcontainer = JSON.parse(read('.devcontainer/devcontainer.json'));
  const features = devcontainer.features;
  const rust = read('rust-toolchain.toml').match(/^channel = "(.+)"$/m)[1];
  const node = JSON.parse(read('package.json')).engines.node.replace(/^>=/, '');
  assert.equal(features['ghcr.io/devcontainers/features/rust:1'].version, rust);
  assert.equal(features['ghcr.io/devcontainers/features/node:1'].version, node);
  assert.equal(devcontainer.forwardPorts, undefined);
  // --ignore-scripts skips the root `prepare` script, which is what points
  // core.hooksPath at .husky. Without it the container silently loses the
  // evidence/graph pre-commit gates, so the same command must reinstall them.
  assert.match(devcontainer.postCreateCommand, /npm ci --ignore-scripts\b/);
  assert.match(devcontainer.postCreateCommand, /&& npm run prepare\b/);
  assert.match(read('package.json'), /"prepare": "husky"/);
});

test('CodeFactor rates the Sites integration', () => {
  assert.ok(parse(read('.codefactor.yml')).ratings.paths.includes('integrations/**'));
});

test('label sync retains private checkout read access alongside label writes', () => {
  const workflow = parse(read('.github/workflows/labels.yml'));
  const permissions = workflow.jobs.sync.permissions ?? workflow.permissions;
  assert.equal(permissions.contents, 'read');
  assert.equal(permissions.issues, 'write');
  assert.deepEqual(workflow.on.push.branches, ['main']);
  assert.equal(workflow.on.pull_request, undefined);
  assert.equal(workflow.on.pull_request_target, undefined);
  assert.equal(workflow.concurrency['cancel-in-progress'], true);
  const checkout = workflow.jobs.sync.steps.find((step) =>
    step.uses?.startsWith('actions/checkout@')
  );
  assert.equal(checkout.with.ref, 'main');
  assert.equal(checkout.with['persist-credentials'], false);
});
