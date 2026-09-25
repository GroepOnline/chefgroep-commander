import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createHash } from 'node:crypto';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SCRIPT = path.join(ROOT, 'scripts/check-release-publish-gates.mjs');

function run(args, opts = {}) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    ...opts,
  });
}

function git(dir, args) {
  return spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
}

function initRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-publish-git-'));
  git(dir, ['init', '-q']);
  git(dir, ['config', 'user.email', 'gate@test']);
  git(dir, ['config', 'user.name', 'gate']);
  fs.writeFileSync(path.join(dir, 'README'), 'a\n');
  git(dir, ['add', 'README']);
  git(dir, ['commit', '-q', '-m', 'root']);
  const main = git(dir, ['rev-parse', 'HEAD']).stdout.trim();
  git(dir, ['branch', '-M', 'main']);
  return { dir, main };
}

function writeManifest(dir, { version, gitSha }) {
  const file = path.join(dir, 'release-manifest.json');
  fs.writeFileSync(
    file,
    `${JSON.stringify({ schema_version: 2, product: 'chefgroep-commander', version, git_sha: gitSha }, null, 2)}\n`,
  );
  return file;
}

function writeArtifact(dir, body = 'artifact-bytes\n') {
  const artifact = path.join(dir, 'chefgroep-commander-deadbeef.tar.gz');
  fs.writeFileSync(artifact, body);
  const hash = createHash('sha256').update(body).digest('hex');
  const sidecar = `${artifact}.sha256`;
  fs.writeFileSync(sidecar, `${hash}  ${path.basename(artifact)}\n`);
  return { artifact, sidecar, hash };
}

test('happy path exits 0 when tag, manifest, ancestor, and digest match', () => {
  const { dir, main } = initRepo();
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-publish-ok-'));
  try {
    const manifest = writeManifest(scratch, { version: '0.1.0', gitSha: main });
    const { artifact, sidecar } = writeArtifact(scratch);
    const r = run([
      `--tag=v0.1.0`,
      `--commit=${main}`,
      `--main-ref=${main}`,
      `--manifest=${manifest}`,
      `--artifact=${artifact}`,
      `--sha256-file=${sidecar}`,
    ]);
    assert.equal(r.status, 0, r.stderr || r.stdout);
    assert.equal(r.stdout, '');
    assert.equal(r.stderr, '');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test('non-semver tag vfoo exits non-zero', () => {
  const { dir, main } = initRepo();
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-publish-tag-'));
  try {
    const manifest = writeManifest(scratch, { version: '0.1.0', gitSha: main });
    const { artifact, sidecar } = writeArtifact(scratch);
    const r = run([
      `--tag=vfoo`,
      `--commit=${main}`,
      `--main-ref=${main}`,
      `--manifest=${manifest}`,
      `--artifact=${artifact}`,
      `--sha256-file=${sidecar}`,
    ]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /tag is not v<semver>/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test('tag version mismatching manifest exits non-zero', () => {
  const { dir, main } = initRepo();
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-publish-mismatch-'));
  try {
    const manifest = writeManifest(scratch, { version: '0.1.0', gitSha: main });
    const { artifact, sidecar } = writeArtifact(scratch);
    const r = run([
      `--tag=v9.9.9`,
      `--commit=${main}`,
      `--main-ref=${main}`,
      `--manifest=${manifest}`,
      `--artifact=${artifact}`,
      `--sha256-file=${sidecar}`,
    ]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /tag version 9\.9\.9 does not match manifest version 0\.1\.0/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test('commit not ancestor of main-ref exits non-zero', () => {
  const { dir, main } = initRepo();
  git(dir, ['checkout', '-q', '-b', 'other']);
  fs.writeFileSync(path.join(dir, 'README'), 'b\n');
  git(dir, ['commit', '-q', '-am', 'other']);
  const other = git(dir, ['rev-parse', 'HEAD']).stdout.trim();
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-publish-anc-'));
  try {
    const manifest = writeManifest(scratch, { version: '0.1.0', gitSha: other });
    const { artifact, sidecar } = writeArtifact(scratch);
    const r = run([
      `--tag=v0.1.0`,
      `--commit=${other}`,
      `--main-ref=${main}`,
      `--git-dir=${dir}`,
      `--manifest=${manifest}`,
      `--artifact=${artifact}`,
      `--sha256-file=${sidecar}`,
    ]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /not an ancestor of main/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test('sha256 sidecar mismatch exits non-zero', () => {
  const { dir, main } = initRepo();
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-publish-hash-'));
  try {
    const manifest = writeManifest(scratch, { version: '0.1.0', gitSha: main });
    const { artifact, sidecar } = writeArtifact(scratch);
    fs.writeFileSync(sidecar, `${'0'.repeat(64)}  ${path.basename(artifact)}\n`);
    const r = run([
      `--tag=v0.1.0`,
      `--commit=${main}`,
      `--main-ref=${main}`,
      `--manifest=${manifest}`,
      `--artifact=${artifact}`,
      `--sha256-file=${sidecar}`,
    ]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /sha256/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test('rollback printer skips current tag and drafts, newest remaining v* wins', () => {
  const r = run([
    '--print-rollback',
    '--tag=v0.2.0',
    `--releases-json=${JSON.stringify([
      { tagName: 'v0.2.0', isDraft: false, createdAt: '2026-08-30T12:00:00Z' },
      { tagName: 'v0.1.1', isDraft: true, createdAt: '2026-08-29T12:00:00Z' },
      { tagName: 'v0.1.0', isDraft: false, createdAt: '2026-08-28T12:00:00Z' },
      { tagName: 'not-a-version', isDraft: false, createdAt: '2026-08-27T12:00:00Z' },
    ])}`,
  ]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'v0.1.0');
});

test('rollback printer prints none when no prior published semver tag exists', () => {
  const r = run([
    '--print-rollback',
    '--tag=v0.1.0',
    `--releases-json=${JSON.stringify([
      { tagName: 'v0.1.0', isDraft: false, createdAt: '2026-08-30T12:00:00Z' },
    ])}`,
  ]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'none');
});

test('annotated tag object peels to a different commit SHA', () => {
  const { dir, main } = initRepo();
  try {
    const tagged = git(dir, ['tag', '-a', 'v0.1.0', '-m', 'release']);
    assert.equal(tagged.status, 0, tagged.stderr);
    const tagObject = git(dir, ['rev-parse', 'v0.1.0']).stdout.trim();
    const peeled = git(dir, ['rev-parse', `${tagObject}^{commit}`]).stdout.trim();
    assert.match(tagObject, /^[0-9a-f]{40}$/);
    assert.equal(peeled, main);
    assert.notEqual(tagObject, peeled);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('release notes start at column 0 and include rollback plus donor pin', () => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-notes-'));
  try {
    const manifest = path.join(scratch, 'release-manifest.json');
    const notes = path.join(scratch, 'notes.md');
    fs.writeFileSync(
      manifest,
      `${JSON.stringify({
        git_sha: 'a'.repeat(40),
        git_tree: 'b'.repeat(40),
        native_target: 'x86_64-unknown-linux-gnu',
        rustc_version: 'rustc 1.81',
      })}\n`,
    );
    const r = spawnSync(
      process.execPath,
      [path.join(ROOT, 'scripts/write-release-notes.mjs'), manifest, notes, 'v0.1.0', 'none'],
      { encoding: 'utf8' },
    );
    assert.equal(r.status, 0, r.stderr);
    const body = fs.readFileSync(notes, 'utf8');
    assert.equal(body.startsWith(' '), false);
    assert.match(body, /^Immutable native artifact for ChefGroep Commander v0\.1\.0\.\n/);
    assert.match(body, /Rollback target: none/);
    assert.match(body, /Donor pin: v0\.2\.47 /);
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
});

test('rollback selects highest lower SemVer, not a later backfill by date', () => {
  const releases = [
    { tagName: 'v0.2.4', isDraft: false, createdAt: '2026-09-16T00:00:00Z' },
    { tagName: 'v0.0.1', isDraft: false, createdAt: '2026-09-17T00:00:00Z' },
    { tagName: 'v0.3.0', isDraft: false, createdAt: '2026-09-18T00:00:00Z' },
  ];
  const r = run(['--print-rollback', '--tag=v0.2.5',
    `--releases-json=${JSON.stringify(releases)}`]);
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), 'v0.2.4');
});

test('reject a release older than an already published stable version', () => {
  const releases = [{ tagName: 'v0.2.4', isDraft: false }];
  const r = run(['--verify-monotonic', '--tag=v0.2.3',
    `--releases-json=${JSON.stringify(releases)}`]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /not newer than published v0\.2\.4/);
});

test('monotonic rejection names the highest blocking release, not list order', () => {
  const releases = [
    { tagName: 'v0.2.4', isDraft: false },
    { tagName: 'v0.9.0', isDraft: false },
    { tagName: 'v0.0.1', isDraft: false },
  ];
  const r = run(['--verify-monotonic', '--tag=v0.2.3',
    `--releases-json=${JSON.stringify(releases)}`]);
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /not newer than published v0\.9\.0/);
});

test('allow a strictly newer release despite later-dated backfill', () => {
  const releases = [{ tagName: 'v0.2.4', isDraft: false },
    { tagName: 'v0.0.1', isDraft: false }];
  const r = run(['--verify-monotonic', '--tag=v0.2.5',
    `--releases-json=${JSON.stringify(releases)}`]);
  assert.equal(r.status, 0, r.stderr);
});
