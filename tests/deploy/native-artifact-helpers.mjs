import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  ALL_INACTIVE_SERVICE_SCOPE_FIXTURE,
  COMMANDERD_STUB,
  writeInstallerArtifact,
} from './fixtures/installer-artifact.mjs';

// Shared by tests/deploy/native-artifact-*.test.mjs. Each file runs in its own
// node --test process, so the installer artifact cache below is per file.
export const root = process.cwd();
export function run(command, args, env = {}) {
  return spawnSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      COMMANDER_SERVICE_SCOPE_FIXTURE: ALL_INACTIVE_SERVICE_SCOPE_FIXTURE,
      ...env,
    },
  });
}
export function target() {
  if (process.platform !== 'linux') return null;
  if (process.arch === 'x64') return 'x86_64-unknown-linux-gnu';
  if (process.arch === 'arm64') return 'aarch64-unknown-linux-gnu';
  return null;
}
export function artifactInfo(dir) {
  const artifact = fs.readdirSync(dir).find((name) => name.endsWith('.tar.gz'));
  assert.ok(artifact);
  const hash = fs
    .readFileSync(path.join(dir, `${artifact}.sha256`), 'utf8')
    .trim()
    .split(/\s+/)[0];
  return { artifact: path.join(dir, artifact), hash };
}
export function fakeBinary(
  dir,
  body = '#!/bin/sh\necho \"usage: commanderd <command>\" >&2\nexit 2\n'
) {
  const file = path.join(dir, 'commanderd');
  fs.writeFileSync(file, body, { mode: 0o755 });
  return file;
}
export function buildNative(
  sha,
  dir,
  nativeTarget = target(),
  body,
  glibcRequired = '2.17',
  env = {}
) {
  const binary = fakeBinary(dir, body);
  const result = run('bash', ['scripts/build-release-artifact.sh', sha, dir], {
    COMMANDER_NATIVE_BINARY: binary,
    COMMANDER_NATIVE_TARGET: nativeTarget,
    COMMANDER_RUSTC_VERSION: 'rustc test',
    COMMANDER_CARGO_VERSION: 'cargo test',
    COMMANDER_GLIBC_REQUIRED: glibcRequired,
    COMMANDER_NATIVE_BUILD_IMAGE: `rust:test@sha256:${'a'.repeat(64)}`,
    ...env,
  });
  assert.equal(result.status, 0, result.stderr);
  return { ...artifactInfo(dir), binary };
}

const installerArtifacts = new Map();

// Installer/cutover tests only need an artifact that satisfies the installer
// contract; a shared minimal fixture gives each test an independent mutable
// copy without another full git-archive + npm-ci + gzip build. The
// builder/determinism tests below continue to call buildNative directly.
export function installerArtifact(sha, dir, nativeTarget = target()) {
  const key = `${sha}:${nativeTarget}`;
  let cached = installerArtifacts.get(key);
  if (!cached) {
    const built = writeInstallerArtifact({ root, sha, dir, nativeTarget });
    const binary = path.join(dir, 'commanderd');
    fs.writeFileSync(binary, COMMANDERD_STUB, { mode: 0o755 });
    cached = {
      name: path.basename(built.artifact),
      bytes: fs.readFileSync(built.artifact),
      sidecar: fs.readFileSync(`${built.artifact}.sha256`),
      binary: fs.readFileSync(binary),
      hash: built.hash,
    };
    installerArtifacts.set(key, cached);
    return { artifact: built.artifact, binary, hash: built.hash };
  }
  const artifact = path.join(dir, cached.name);
  const binary = path.join(dir, 'commanderd');
  fs.writeFileSync(artifact, cached.bytes);
  fs.writeFileSync(`${artifact}.sha256`, cached.sidecar);
  fs.writeFileSync(binary, cached.binary, { mode: 0o755 });
  return { artifact, binary, hash: cached.hash };
}
export function buildNativeZig(sha, dir, nativeTarget = target(), overrides = {}) {
  const binary = fakeBinary(dir);
  const result = run('bash', ['scripts/build-release-artifact.sh', sha, dir], {
    COMMANDER_NATIVE_BINARY: binary,
    COMMANDER_NATIVE_TARGET: nativeTarget,
    COMMANDER_RUSTC_VERSION: 'rustc 1.98.0 test',
    COMMANDER_CARGO_VERSION: 'cargo 1.98.0 test',
    COMMANDER_GLIBC_REQUIRED: '2.17',
    COMMANDER_NATIVE_BUILD_BACKEND: 'zig',
    COMMANDER_NATIVE_ZIG_VERSION: '0.16.0',
    COMMANDER_NATIVE_CARGO_ZIGBUILD_VERSION: '0.23.4',
    COMMANDER_NATIVE_ZIG_TARGET: `${nativeTarget}.2.36`,
    ...overrides,
  });
  assert.equal(result.status, 0, result.stderr);
  return { ...artifactInfo(dir), binary };
}
export function buildNativeHost(sha, dir, nativeTarget = target()) {
  const binary = fakeBinary(dir);
  const result = run('bash', ['scripts/build-release-artifact.sh', sha, dir], {
    COMMANDER_NATIVE_BINARY: binary,
    COMMANDER_NATIVE_TARGET: nativeTarget,
    COMMANDER_RUSTC_VERSION: 'rustc host test',
    COMMANDER_CARGO_VERSION: 'cargo host test',
    COMMANDER_GLIBC_REQUIRED: '2.17',
    COMMANDER_NATIVE_BUILD_BACKEND: 'host',
  });
  assert.equal(result.status, 0, result.stderr);
  return { ...artifactInfo(dir), binary };
}
