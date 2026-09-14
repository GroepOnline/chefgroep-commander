import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const root = process.cwd();

function run(command, args, env = {}) {
  return spawnSync(command, args, { cwd: root, encoding: 'utf8', env: { ...process.env, ...env } });
}

function nativeTarget() {
  if (process.platform !== 'linux') return null;
  if (process.arch === 'x64') return 'x86_64-unknown-linux-gnu';
  if (process.arch === 'arm64') return 'aarch64-unknown-linux-gnu';
  return null;
}

function readRegularFile(file) {
  let descriptor;
  try {
    descriptor = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    const stat = fs.fstatSync(descriptor);
    assert.equal(stat.isFile(), true);
    return { text: fs.readFileSync(descriptor, 'utf8'), mode: stat.mode & 0o777 };
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

function buildNative(sha, dir, target) {
  const binary = path.join(dir, 'commanderd');
  fs.writeFileSync(binary, '#!/bin/sh\necho "usage: commanderd <command>" >&2\nexit 2\n', {
    mode: 0o755,
  });
  const result = run('bash', ['scripts/build-release-artifact.sh', sha, dir], {
    COMMANDER_NATIVE_BINARY: binary,
    COMMANDER_NATIVE_TARGET: target,
    COMMANDER_RUSTC_VERSION: 'rustc test',
    COMMANDER_CARGO_VERSION: 'cargo test',
    COMMANDER_GLIBC_REQUIRED: '2.17',
    COMMANDER_NATIVE_BUILD_IMAGE: `rust:test@sha256:${'a'.repeat(64)}`,
  });
  assert.equal(result.status, 0, result.stderr);
  const artifact = fs.readdirSync(dir).find((name) => name.endsWith('.tar.gz'));
  assert.ok(artifact);
  const hash = fs
    .readFileSync(path.join(dir, `${artifact}.sha256`), 'utf8')
    .trim()
    .split(/\s+/)[0];
  return { artifact: path.join(dir, artifact), hash };
}

test('install records the tarball digest beside the release and fails closed when it diverges', () => {
  const target = nativeTarget();
  if (!target) return;
  const sha = run('git', ['rev-parse', 'HEAD']).stdout.trim();
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-digest-out-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-digest-home-'));
  const env = { HOME: home, XDG_CONFIG_HOME: path.join(home, '.config') };
  try {
    const built = buildNative(sha, out, target);
    const args = [
      'deploy/linux/install-artifact.sh',
      `--artifact=${built.artifact}`,
      `--sha256=${built.hash}`,
      '--require-native',
      '--apply',
    ];
    let result = run('bash', args, env);
    assert.equal(result.status, 0, result.stderr);

    const releases = path.join(home, '.local', 'share', 'chefgroep-commander', 'releases');
    const sidecar = path.join(releases, `${sha}.artifact.sha256`);
    let observedSidecar = readRegularFile(sidecar);
    assert.equal(observedSidecar.text.trim(), built.hash.toLowerCase());
    assert.equal(observedSidecar.mode, 0o600);
    assert.equal(
      fs.existsSync(path.join(releases, sha, `${sha}.artifact.sha256`)),
      false,
      'release tree stays byte-identical to the artifact'
    );
    assert.deepEqual(
      fs.readdirSync(releases).filter((name) => name.includes('.tmp.')),
      []
    );

    result = run('bash', args, env);
    assert.equal(result.status, 0, result.stderr);
    observedSidecar = readRegularFile(sidecar);
    assert.equal(observedSidecar.text.trim(), built.hash.toLowerCase());

    fs.writeFileSync(sidecar, `${'f'.repeat(64)}\n`);
    result = run('bash', args, env);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /differs from recorded/);
    observedSidecar = readRegularFile(sidecar);
    assert.equal(
      observedSidecar.text.trim(),
      'f'.repeat(64),
      'divergent record is never overwritten'
    );

    fs.symlinkSync('/dev/null', `${sidecar}.link`);
    fs.renameSync(`${sidecar}.link`, sidecar);
    result = run('bash', args, env);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /not a regular file/);
  } finally {
    for (const dir of [out, home]) fs.rmSync(dir, { recursive: true, force: true });
  }
});
