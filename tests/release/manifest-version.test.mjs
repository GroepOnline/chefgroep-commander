import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { buildTest } from '../helpers.mjs';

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

function extractManifest(tarball) {
  for (const entry of ['./release-manifest.json', 'release-manifest.json']) {
    const extracted = run('tar', ['-xOf', tarball, entry]);
    if (extracted.status === 0) {
      return { entry, manifest: JSON.parse(extracted.stdout) };
    }
  }
  assert.fail('release-manifest.json not in tarball');
}

// The import and manifest assertions only read the archive. Build each
// determinism input once in its own directory; the first archive may be reused
// by read-only assertions, but never as a substitute for the second input.
const fresh = { env: { COMMANDER_RUNTIME_DEPS_CACHE: '0' } };
const profileDirs = {
  first: fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-source-first-')),
  second: fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-source-second-')),
};
test.after(() => {
  for (const dir of Object.values(profileDirs)) fs.rmSync(dir, { recursive: true, force: true });
});
const profiles = new Map();

function sourceProfile(slot) {
  if (!profiles.has(slot)) {
    const sha = run('git', ['rev-parse', 'HEAD']).stdout.trim();
    const built = run('bash', [BUILD, sha, profileDirs[slot]], fresh);
    const profile = { sha, built, file: null };
    if (built.status === 0) profile.file = artifactTarball(profileDirs[slot]);
    profiles.set(slot, profile);
  }
  const profile = profiles.get(slot);
  assert.equal(profile.built.status, 0, profile.built.stderr || profile.built.stdout);
  return { sha: profile.sha, file: profile.file };
}

function firstSourceProfile() {
  return sourceProfile('first');
}

test('isolated unpacked source artifact can import the gateway', () => {
  const { file } = firstSourceProfile();
  const unpacked = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-unpacked-gateway-'));
  try {
    const extracted = run('tar', ['-xzf', file, '-C', unpacked]);
    assert.equal(extracted.status, 0, extracted.stderr);
    for (const filename of [
      'openai-tunnel-client.lock.json',
      'openai-tunnel-client.SHA256SUMS.txt',
    ]) {
      assert.ok(
        fs.statSync(path.join(unpacked, 'third_party', filename)).size > 0,
        `${filename} missing from shipped artifact`
      );
    }
    const pinnedDryRun = run('node', ['packages/ingress-openai-tunnel/src/install-pinned.mjs'], {
      cwd: unpacked,
    });
    assert.equal(pinnedDryRun.status, 0, pinnedDryRun.stderr || pinnedDryRun.stdout);
    assert.equal(JSON.parse(pinnedDryRun.stdout).tag, 'v0.0.14');
    const imported = run(
      'node',
      ['--input-type=module', '--eval', "import('./packages/gateway/src/server.mjs')"],
      {
        cwd: unpacked,
        env: {
          ...process.env,
          COMMANDER_TEST_ISOLATED: '1',
          DESKTOP_COMMANDER_DISABLE_TELEMETRY: '1',
        },
      }
    );
    assert.equal(imported.status, 0, imported.stderr || imported.stdout);
  } finally {
    fs.rmSync(unpacked, { recursive: true, force: true });
  }
});

buildTest('source-profile artifact manifest carries package.json version', () => {
  const { sha, file } = firstSourceProfile();
  const { entry, manifest } = extractManifest(file);
  assert.equal(entry, './release-manifest.json');
  assert.equal(manifest.git_sha, sha);
  assert.equal(manifest.version, packageVersionAt(sha));
  assert.equal(manifest.schema_version, 1);
  assert.equal(manifest.product, 'chefgroep-commander');
});

buildTest('two source-profile builds of HEAD produce identical .sha256 files', () => {
  const first = sourceProfile('first');
  const second = sourceProfile('second');
  const firstBytes = fs.readFileSync(first.file);
  const secondBytes = fs.readFileSync(second.file);
  assert.deepEqual(firstBytes, secondBytes);
  const hashA = fs.readFileSync(`${first.file}.sha256`);
  const hashB = fs.readFileSync(`${second.file}.sha256`);
  assert.deepEqual(hashA, hashB);
});

test('source builder exits non-zero when package.json version is missing', () => {
  const source = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-manifest-nover-'));
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-manifest-nover-out-'));
  try {
    fs.writeFileSync(
      path.join(source, 'package.json'),
      `${JSON.stringify({ name: 'fixture' }, null, 2)}\n`
    );
    fs.writeFileSync(
      path.join(source, 'package-lock.json'),
      `${JSON.stringify({ name: 'fixture', lockfileVersion: 3, requires: true, packages: {} }, null, 2)}\n`
    );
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
