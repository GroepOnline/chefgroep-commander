import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BUILD = path.join(ROOT, 'scripts/build-release-artifact.sh');
const SOURCE_BUILD = path.join(ROOT, 'scripts/build-runtime-from-source.sh');
function packageVersionAt(sha) {
  const shown = run('git', ['show', `${sha}:package.json`]);
  assert.equal(shown.status, 0, shown.stderr);
  return JSON.parse(shown.stdout).version;
}

function run(command, args, opts = {}) {
  return spawnSync(command, args, {
    cwd: ROOT,
    encoding: 'utf8',
    ...opts,
    env: { ...process.env, ...opts.env },
  });
}

function artifactTarball(dir) {
  const name = fs.readdirSync(dir).find((entry) => entry.endsWith('.tar.gz'));
  assert.ok(name, `no .tar.gz in ${dir}: ${fs.readdirSync(dir).join(',')}`);
  return path.join(dir, name);
}

function manifestEntryPath(tarball) {
  const listed = run('tar', ['-tzf', tarball]);
  assert.equal(listed.status, 0, listed.stderr);
  const entries = listed.stdout.split('\n').filter(Boolean);
  const match = entries.find((entry) => entry === './release-manifest.json' || entry === 'release-manifest.json');
  assert.ok(match, `release-manifest.json not in tarball; entries=${entries.slice(0, 20).join(',')}`);
  return match;
}

function extractManifest(tarball) {
  const entry = manifestEntryPath(tarball);
  const extracted = run('tar', ['-xOf', tarball, entry]);
  assert.equal(extracted.status, 0, extracted.stderr);
  return { entry, manifest: JSON.parse(extracted.stdout) };
}

test('isolated unpacked source artifact can import the gateway', () => {
  const sha = run('git', ['rev-parse', 'HEAD']).stdout.trim();
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-unpacked-gateway-out-'));
  const unpacked = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-unpacked-gateway-'));
  try {
    const built = run('bash', [BUILD, sha, out]);
    assert.equal(built.status, 0, built.stderr || built.stdout);
    const extracted = run('tar', ['-xzf', artifactTarball(out), '-C', unpacked]);
    assert.equal(extracted.status, 0, extracted.stderr);
    const imported = run('node', ['--input-type=module', '--eval', "import('./packages/gateway/src/server.mjs')"], {
      cwd: unpacked,
      env: {
        ...process.env,
        COMMANDER_TEST_ISOLATED: '1',
        DESKTOP_COMMANDER_DISABLE_TELEMETRY: '1',
      },
    });
    assert.equal(imported.status, 0, imported.stderr || imported.stdout);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
    fs.rmSync(unpacked, { recursive: true, force: true });
  }
});

test('source-profile artifact manifest carries package.json version', () => {
  const sha = run('git', ['rev-parse', 'HEAD']).stdout.trim();
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-manifest-ver-'));
  try {
    const built = run('bash', [BUILD, sha, out]);
    assert.equal(built.status, 0, built.stderr || built.stdout);
    const { entry, manifest } = extractManifest(artifactTarball(out));
    assert.equal(entry, './release-manifest.json');
    assert.equal(manifest.version, packageVersionAt(sha));
    assert.equal(manifest.schema_version, 1);
    assert.equal(manifest.product, 'chefgroep-commander');
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
  }
});

test('two source-profile builds of HEAD produce identical .sha256 files', () => {
  const sha = run('git', ['rev-parse', 'HEAD']).stdout.trim();
  const a = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-manifest-det-a-'));
  const b = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-manifest-det-b-'));
  try {
    const first = run('bash', [BUILD, sha, a]);
    assert.equal(first.status, 0, first.stderr || first.stdout);
    const second = run('bash', [BUILD, sha, b]);
    assert.equal(second.status, 0, second.stderr || second.stdout);
    const hashA = fs.readFileSync(`${artifactTarball(a)}.sha256`);
    const hashB = fs.readFileSync(`${artifactTarball(b)}.sha256`);
    assert.deepEqual(hashA, hashB);
  } finally {
    fs.rmSync(a, { recursive: true, force: true });
    fs.rmSync(b, { recursive: true, force: true });
  }
});

test('source builder exits non-zero when package.json version is missing', () => {
  const source = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-manifest-nover-'));
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-manifest-nover-out-'));
  try {
    fs.writeFileSync(path.join(source, 'package.json'), `${JSON.stringify({ name: 'fixture' }, null, 2)}\n`);
    fs.writeFileSync(path.join(source, 'package-lock.json'), `${JSON.stringify({ name: 'fixture', lockfileVersion: 3, requires: true, packages: {} }, null, 2)}\n`);
    fs.writeFileSync(path.join(source, 'Cargo.toml'), '[workspace]\nmembers = []\n');
    fs.writeFileSync(path.join(source, 'Cargo.lock'), '# fixture\n');
    fs.mkdirSync(path.join(source, 'packages'));
    fs.mkdirSync(path.join(source, 'crates'));
    fs.mkdirSync(path.join(source, 'deploy/linux'), { recursive: true });
    const sha = 'a'.repeat(40);
    const tree = 'b'.repeat(40);
    const result = run('bash', [SOURCE_BUILD, source, sha, tree, '1', out]);
    assert.notEqual(result.status, 0);
    assert.equal(result.status, 2);
    assert.match(result.stderr, /version/i);
  } finally {
    fs.rmSync(source, { recursive: true, force: true });
    fs.rmSync(out, { recursive: true, force: true });
  }
});
