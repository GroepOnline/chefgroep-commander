import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const workflow = fs.readFileSync(path.join(root, '.github/workflows/release.yml'), 'utf8');
const script = path.join(root, 'scripts/check-release-readiness.sh');

test('release readiness cannot tag, publish or obtain write permissions', () => {
  assert.doesNotMatch(workflow, /contents:\s*write|\bgit\s+push\b|\bgh\s+release\s+(?:create|edit|upload)\b/);
  assert.match(workflow, /contents:\s*read/);
  assert.match(workflow, /persist-credentials:\s*false/);
  assert.match(workflow, /bash scripts\/check-release-readiness\.sh/);
  assert.match(workflow, /refs\/heads\/main/);
  const publisher = fs.readFileSync(path.join(root, '.github/workflows/release-artifact.yml'), 'utf8');
  assert.match(publisher, /Gate and publish GitHub Release/);
});

test('release readiness triggers for every version and preflight input', () => {
  for (const path of [
    'package.json',
    'package-lock.json',
    'Cargo.toml',
    '.github/workflows/release.yml',
    '.github/workflows/release-artifact.yml',
    'scripts/check-release-readiness.sh',
    'scripts/check-version-sync.mjs',
  ]) {
    assert.match(workflow, new RegExp(`^\\s*- [\\'\\"]?${path.replaceAll('.', '\\.')}`, 'm'), path);
  }
  assert.match(workflow, /'packages\/\*\*\/package\.json'/);
});

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-release-readiness-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.mkdirSync(path.join(dir, 'scripts'));
  fs.mkdirSync(path.join(dir, '.github/workflows'), { recursive: true });
  fs.copyFileSync(script, path.join(dir, 'scripts/check-release-readiness.sh'));
  fs.copyFileSync(path.join(root, 'scripts/check-version-sync.mjs'),
    path.join(dir, 'scripts/check-version-sync.mjs'));
  fs.writeFileSync(path.join(dir, 'package.json'), '{"version":"0.2.5"}\n');
  fs.writeFileSync(
    path.join(dir, 'package-lock.json'),
    '{"version":"0.2.5","lockfileVersion":3,"packages":{"":{"version":"0.2.5"}}}\n',
  );
  fs.writeFileSync(path.join(dir, 'Cargo.toml'), '[workspace.package]\nversion = "0.2.5"\n');
  fs.writeFileSync(path.join(dir, '.github/workflows/release-artifact.yml'), 'name: trusted publisher\n');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'ci-fixture@example.invalid');
  git(dir, 'config', 'user.name', 'CI Fixture');
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', 'fixture');
  return { dir, sha: git(dir, 'rev-parse', 'HEAD') };
}

function preflight(dir, sha, ref = 'refs/heads/main') {
  return spawnSync('bash', [path.join(dir, 'scripts/check-release-readiness.sh')], {
    cwd: dir, encoding: 'utf8', timeout: 5000,
    env: { ...process.env, GITHUB_SHA: sha, GITHUB_REF: ref },
  });
}
test('untagged synchronized main is a read-only preflight', (t) => {
  const { dir, sha } = fixture(t);
  const r = preflight(dir, sha);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /available for a separately authorized release cut/);
  assert.equal(git(dir, 'tag', '--list'), '');
  assert.equal(git(dir, 'status', '--porcelain'), '');
});
test('an existing tag to the exact commit is accepted without mutation', (t) => {
  const { dir, sha } = fixture(t);
  git(dir, 'tag', '-a', 'v0.2.5', '-m', 'existing release');
  const r = preflight(dir, sha);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /existing v0.2.5 matches/);
  assert.equal(git(dir, 'rev-parse', 'v0.2.5^{commit}'), sha);
});

test('reject stale version tag pointing at an earlier commit', (t) => {
  const { dir, sha } = fixture(t);
  git(dir, 'tag', '-a', 'v0.2.5', '-m', 'already cut');
  fs.writeFileSync(path.join(dir, 'next.txt'), 'unreleased changes\n');
  git(dir, 'add', 'next.txt');
  git(dir, 'commit', '-qm', 'next commit');
  const next = git(dir, 'rev-parse', 'HEAD');
  const r = preflight(dir, next);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /version bump before cutting/);
  assert.equal(git(dir, 'rev-parse', 'v0.2.5^{commit}'), sha);
});
test('later main can repair orchestration while preserving the immutable tag', (t) => {
  const { dir, sha } = fixture(t);
  git(dir, 'tag', '-a', 'v0.2.5', '-m', 'already cut');
  fs.appendFileSync(path.join(dir, '.github/workflows/release-artifact.yml'), '# login repair\n');
  fs.mkdirSync(path.join(dir, 'docs'));
  fs.writeFileSync(path.join(dir, 'docs/release.md'), 'Publication clarification\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', 'repair publication');
  const r = preflight(dir, git(dir, 'rev-parse', 'HEAD'));
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /reuse immutable v0.2.5/);
  assert.equal(git(dir, 'rev-parse', 'v0.2.5^{commit}'), sha);
  assert.equal(git(dir, 'status', '--porcelain'), '');
});

test('allowlisted changes cannot hide runtime changes or renamed source', (t) => {
  for (const rename of [false, true]) {
    const { dir, sha } = fixture(t);
    fs.mkdirSync(path.join(dir, 'packages/runtime'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'packages/runtime/server.mjs'), 'export const value = 1;\n');
    git(dir, 'add', '.');
    git(dir, 'commit', '-qm', 'runtime');
    git(dir, 'tag', '-a', 'v0.2.5', '-m', 'already cut');
    fs.mkdirSync(path.join(dir, 'docs'));
    if (rename) git(dir, 'mv', 'packages/runtime/server.mjs', 'docs/server.mjs');
    else {
      fs.writeFileSync(path.join(dir, 'packages/runtime/server.mjs'), 'export const value = 2;\n');
      fs.writeFileSync(path.join(dir, 'docs/release.md'), 'Clarification\n');
    }
    git(dir, 'add', '.');
    git(dir, 'commit', '-qm', 'changed runtime');
    const r = preflight(dir, git(dir, 'rev-parse', 'HEAD'));
    assert.equal(r.status, 1);
    assert.match(r.stderr, /version bump before cutting/);
  }
});

test('an unrelated tag cannot be reused even when the tree matches', (t) => {
  const { dir, sha } = fixture(t);
  git(dir, 'checkout', '-q', '--orphan', 'unrelated');
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', 'unrelated identical tree');
  git(dir, 'tag', '-a', 'v0.2.5', '-m', 'unrelated');
  git(dir, 'checkout', '-q', 'main');
  const r = preflight(dir, sha);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /not an ancestor/);
});

test('reject non-main events and mismatched checked-out commits', (t) => {
  const { dir, sha } = fixture(t);
  const branch = preflight(dir, sha, 'refs/heads/feature');
  assert.equal(branch.status, 2);
  assert.match(branch.stderr, /main branch/);
  const mismatch = preflight(dir, '0'.repeat(40));
  assert.equal(mismatch.status, 1);
  assert.match(mismatch.stderr, /exact triggering commit/);
});

test('a dirty manifest cannot fake the checked-out release version', (t) => {
  const { dir, sha } = fixture(t);
  fs.writeFileSync(path.join(dir, 'package.json'), '{"version":"9.9.9"}\n');
  const r = preflight(dir, sha);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /clean checked-out version manifests/);
  assert.equal(git(dir, 'tag', '--list'), '');
});
test('release readiness refuses committed version drift', (t) => {
  const { dir } = fixture(t);
  fs.writeFileSync(path.join(dir, 'Cargo.toml'), '[workspace.package]\nversion = "0.2.4"\n');
  git(dir, 'add', 'Cargo.toml');
  git(dir, 'commit', '-qm', 'version drift');
  const r = preflight(dir, git(dir, 'rev-parse', 'HEAD'));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /version sync mismatch/);
});

test('release readiness refuses a commit without its npm lockfile', (t) => {
  const { dir } = fixture(t);
  fs.unlinkSync(path.join(dir, 'package-lock.json'));
  git(dir, 'add', 'package-lock.json');
  git(dir, 'commit', '-qm', 'delete lockfile');
  const r = preflight(dir, git(dir, 'rev-parse', 'HEAD'));
  assert.equal(r.status, 1);
  assert.match(r.stderr, /missing root package-lock\.json/);
});


test('publisher enforces the main-to-tag gate before executing the tagged source', () => {
  const publisher = fs.readFileSync(path.join(root, '.github/workflows/release-artifact.yml'), 'utf8');
  const publish = publisher.split('\n  publish:\n')[1];
  assert.ok(publish, 'missing trusted publisher job');
  assert.ok(publish.includes('RELEASE_TAG: ${{ inputs.release_tag }}'));
  const gate = publish.indexOf('bash scripts/check-release-readiness.sh');
  const pin = publish.indexOf('install -m 0500 scripts/publish-release-images.sh');
  const checkout = publish.indexOf('git checkout --detach "$SOURCE_SHA"');
  const execute = publish.indexOf('bash "$COMMANDER_PUBLISH_HELPER"');
  assert.ok(gate >= 0 && gate < pin && pin < checkout && checkout < execute,
    'publisher must check main before pinning helper, then checkout immutable tag');
  assert.doesNotMatch(publish, /bash scripts\/publish-release-images\.sh/);
  const helper = fs.readFileSync(path.join(root, 'scripts/publish-release-images.sh'), 'utf8');
  assert.match(helper, /spawnSync\("\.\/bin\/commanderd", \[\]/);
  assert.doesNotMatch(helper, /spawnSync\("\.\/bin\/commanderd", \["--help"\]/);
});

test('same-version main can repair the trusted publisher helper, not arbitrary executable paths', (t) => {
  const { dir } = fixture(t);
  git(dir, 'tag', '-a', 'v0.2.5', '-m', 'immutable release source');
  fs.writeFileSync(path.join(dir, 'scripts/publish-release-images.sh'), '# publication-only fix\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', 'repair publisher helper');
  const accepted = preflight(dir, git(dir, 'rev-parse', 'HEAD'));
  assert.equal(accepted.status, 0, accepted.stderr);

  fs.mkdirSync(path.join(dir, '.github/scripts'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.github/scripts/payload.js'), 'export const runtime = true;\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', 'inject executable under github configuration');
  const refused = preflight(dir, git(dir, 'rev-parse', 'HEAD'));
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /version bump before cutting/);
});

test('an unrelated workflow cannot change under an immutable release tag', (t) => {
  const { dir } = fixture(t);
  git(dir, 'tag', '-a', 'v0.2.5', '-m', 'immutable release source');
  fs.writeFileSync(path.join(dir, '.github/workflows/ci.yml'), 'name: arbitrary executable CI\n');
  git(dir, 'add', '.');
  git(dir, 'commit', '-qm', 'add executable unrelated workflow');
  const refused = preflight(dir, git(dir, 'rev-parse', 'HEAD'));
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /version bump before cutting/);
});

test('publication rejects dispatch tag different from current main version, even when tag does not exist', (t) => {
  const { dir, sha } = fixture(t);
  const mismatch = spawnSync('bash', [path.join(dir, 'scripts/check-release-readiness.sh')], {
    cwd: dir, encoding: 'utf8', timeout: 5000,
    env: { ...process.env, GITHUB_SHA: sha, GITHUB_REF: 'refs/heads/main', RELEASE_TAG: 'v0.3.0' },
  });
  assert.equal(mismatch.status, 1);
  assert.match(mismatch.stderr, /disagrees with main version/);
  const valid = spawnSync('bash', [path.join(dir, 'scripts/check-release-readiness.sh')], {
    cwd: dir, encoding: 'utf8', timeout: 5000,
    env: { ...process.env, GITHUB_SHA: sha, GITHUB_REF: 'refs/heads/main', RELEASE_TAG: 'v0.2.5' },
  });
  assert.equal(valid.status, 0, valid.stderr);
});
