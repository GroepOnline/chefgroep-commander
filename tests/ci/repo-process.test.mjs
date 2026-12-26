import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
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

const SKIP_WALK_DIRS = new Set(['.git', 'node_modules', 'target']);
const VENDOR_UPSTREAM_PREFIX = 'vendor/upstream-desktop-commander';
const ECOSYSTEM_MANIFESTS = [
  ['npm', 'package-lock.json'],
  ['docker', 'Dockerfile'],
  ['cargo', 'Cargo.lock'],
];

function discoverManifestRoots(baseDir, manifestName) {
  const roots = [];
  const walk = (relDir) => {
    const absDir = relDir ? path.join(baseDir, relDir) : baseDir;
    for (const entry of readdirSync(absDir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const entryRel = relDir ? `${relDir}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (
          SKIP_WALK_DIRS.has(entry.name) ||
          entryRel === VENDOR_UPSTREAM_PREFIX ||
          entryRel.startsWith(`${VENDOR_UPSTREAM_PREFIX}/`)
        ) {
          continue;
        }
        walk(entryRel);
      } else if (entry.isFile() && entry.name === manifestName) {
        roots.push(relDir ? `/${relDir}` : '/');
      }
    }
  };
  walk('');
  return roots.sort();
}

function normalizeDependabotDir(dir) {
  assert.equal(
    typeof dir,
    'string',
    'every Dependabot update must declare directory or directories'
  );
  assert.ok(dir.length > 0, 'Dependabot directory must not be empty');
  return dir.length > 1 ? dir.replace(/\/+$/, '') : dir;
}

function extractUpdateDirs(update) {
  if (Array.isArray(update.directories)) {
    assert.ok(
      update.directories.length > 0,
      `${update['package-ecosystem']} directories must not be empty`
    );
    return update.directories.map(normalizeDependabotDir);
  }
  return [normalizeDependabotDir(update.directory)];
}

function assertDependabotCoverage(baseDir, config) {
  const dirsByEcosystem = new Map();
  const allDirs = [];
  for (const update of config.updates) {
    const ecosystem = update['package-ecosystem'];
    const updateDirs = extractUpdateDirs(update);
    allDirs.push(...updateDirs);
    const set = dirsByEcosystem.get(ecosystem) ?? new Set();
    for (const dir of updateDirs) set.add(dir);
    dirsByEcosystem.set(ecosystem, set);
  }

  for (const [ecosystem, manifestName] of ECOSYSTEM_MANIFESTS) {
    const discovered = discoverManifestRoots(baseDir, manifestName);
    assert.ok(discovered.length > 0, `expected at least one ${manifestName} in ${baseDir}`);
    const covered = dirsByEcosystem.get(ecosystem) ?? new Set();
    const uncovered = discovered.filter((dir) => !covered.has(dir));
    assert.deepEqual(
      uncovered,
      [],
      `Dependabot ${ecosystem} is missing coverage for ${manifestName} root(s): ${uncovered.join(', ')}`
    );
    for (const dir of covered) {
      assert.ok(
        existsSync(path.join(baseDir, dir, manifestName)),
        `Dependabot ${ecosystem} directory ${dir} is missing ${manifestName}`
      );
    }
  }

  assert.ok(!allDirs.some((dir) => dir.includes('vendor')));
  for (const eco of ['npm', 'cargo', 'github-actions', 'docker']) {
    assert.ok(dirsByEcosystem.has(eco), eco);
  }
}

test('Dependabot covers every lockfile root except the vendored upstream', () => {
  assertDependabotCoverage(root, dependabot);
});

test('Dependabot coverage check fails when a lockfile or Dockerfile root is uncovered', () => {
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'dependabot-coverage-'));
  try {
    const touch = (relPath) => {
      const fullPath = path.join(tmpDir, relPath);
      mkdirSync(path.dirname(fullPath), { recursive: true });
      writeFileSync(fullPath, '');
    };
    touch('package-lock.json');
    touch('services/worker/package-lock.json');
    touch('Cargo.lock');
    touch('deploy/container/Dockerfile');
    touch('deploy/extra/Dockerfile');
    touch('vendor/upstream-desktop-commander/Dockerfile');
    touch('node_modules/fake/package-lock.json');

    const baseUpdates = [
      { 'package-ecosystem': 'github-actions', directory: '/' },
      { 'package-ecosystem': 'cargo', directory: '/' },
      { 'package-ecosystem': 'npm', directory: '/' },
      { 'package-ecosystem': 'docker', directories: ['/deploy/container'] },
    ];

    assert.throws(
      () => assertDependabotCoverage(tmpDir, { updates: baseUpdates }),
      /\/services\/worker/
    );

    const withAllNpm = [
      ...baseUpdates,
      { 'package-ecosystem': 'npm', directory: '/services/worker' },
    ];
    assert.throws(
      () => assertDependabotCoverage(tmpDir, { updates: withAllNpm }),
      /\/deploy\/extra/
    );

    const complete = [
      { 'package-ecosystem': 'github-actions', directory: '/' },
      { 'package-ecosystem': 'cargo', directory: '/' },
      { 'package-ecosystem': 'npm', directory: '/' },
      { 'package-ecosystem': 'npm', directory: '/services/worker' },
      { 'package-ecosystem': 'docker', directories: ['/deploy/container', '/deploy/extra'] },
    ];
    assert.doesNotThrow(() => assertDependabotCoverage(tmpDir, { updates: complete }));
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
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
  // core.hooksPath at .githooks. Without it the container silently loses the
  // evidence/graph pre-commit gates, so the same command must reinstall them.
  assert.match(devcontainer.postCreateCommand, /npm ci --ignore-scripts\b/);
  assert.match(devcontainer.postCreateCommand, /&& npm run prepare\b/);
  assert.match(read('package.json'), /"prepare": "bash scripts\/install-hooks\.sh"/);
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
