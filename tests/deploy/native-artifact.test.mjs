import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { buildTest } from '../helpers.mjs';

const root = process.cwd();
function run(command, args, env = {}) {
  return spawnSync(command, args, { cwd: root, encoding: 'utf8', env: { ...process.env, ...env } });
}
function target() {
  if (process.platform !== 'linux') return null;
  if (process.arch === 'x64') return 'x86_64-unknown-linux-gnu';
  if (process.arch === 'arm64') return 'aarch64-unknown-linux-gnu';
  return null;
}
function artifactInfo(dir) {
  const artifact = fs.readdirSync(dir).find((name) => name.endsWith('.tar.gz'));
  assert.ok(artifact);
  const hash = fs
    .readFileSync(path.join(dir, `${artifact}.sha256`), 'utf8')
    .trim()
    .split(/\s+/)[0];
  return { artifact: path.join(dir, artifact), hash };
}
function fakeBinary(dir, body = '#!/bin/sh\necho \"usage: commanderd <command>\" >&2\nexit 2\n') {
  const file = path.join(dir, 'commanderd');
  fs.writeFileSync(file, body, { mode: 0o755 });
  return file;
}
function buildNative(sha, dir, nativeTarget = target(), body, glibcRequired = '2.17', env = {}) {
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

// Installer tests need independent copies, not another identical archive build.
// The builder/determinism tests below continue to call buildNative directly.
function installerArtifact(sha, dir, nativeTarget = target()) {
  const key = `${sha}:${nativeTarget}`;
  let cached = installerArtifacts.get(key);
  if (!cached) {
    const built = buildNative(sha, dir, nativeTarget);
    cached = {
      name: path.basename(built.artifact),
      bytes: fs.readFileSync(built.artifact),
      sidecar: fs.readFileSync(`${built.artifact}.sha256`),
      binary: fs.readFileSync(built.binary),
      hash: built.hash,
    };
    installerArtifacts.set(key, cached);
    return built;
  }
  const artifact = path.join(dir, cached.name);
  const binary = path.join(dir, 'commanderd');
  fs.writeFileSync(artifact, cached.bytes);
  fs.writeFileSync(`${artifact}.sha256`, cached.sidecar);
  fs.writeFileSync(binary, cached.binary, { mode: 0o755 });
  return { artifact, binary, hash: cached.hash };
}
function buildNativeZig(sha, dir, nativeTarget = target(), overrides = {}) {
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
function buildNativeHost(sha, dir, nativeTarget = target()) {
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

buildTest(
  'native artifact carries target, exact binary digest and deterministic package bytes',
  () => {
    const nativeTarget = target();
    if (!nativeTarget) return;
    const sha = run('git', ['rev-parse', 'HEAD']).stdout.trim();
    const a = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-native-a-'));
    const b = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-native-b-'));
    const unpack = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-native-unpack-'));
    try {
      const fresh = { COMMANDER_RUNTIME_DEPS_CACHE: '0' };
      const first = buildNative(sha, a, nativeTarget, undefined, '2.17', fresh);
      const second = buildNative(sha, b, nativeTarget, undefined, '2.17', fresh);
      assert.equal(first.hash, second.hash);
      let result = run('tar', ['-xzf', first.artifact, '-C', unpack]);
      assert.equal(result.status, 0, result.stderr);
      const manifest = JSON.parse(
        fs.readFileSync(path.join(unpack, 'release-manifest.json'), 'utf8')
      );
      assert.equal(manifest.schema_version, 2);
      assert.equal(manifest.artifact_format, 'runtime-native-tar-gzip-v2');
      assert.equal(manifest.native_target, nativeTarget);
      assert.equal(manifest.commanderd_path, 'bin/commanderd');
      assert.equal(manifest.linux_glibc_required, '2.17');
      assert.match(manifest.native_build_image, /^rust:test@sha256:[a-f0-9]{64}$/);
      assert.equal(manifest.native_build_backend, 'container');
      const bytes = fs.readFileSync(path.join(unpack, 'bin/commanderd'));
      assert.equal(
        manifest.commanderd_sha256,
        crypto.createHash('sha256').update(bytes).digest('hex')
      );
      assert.ok(fs.statSync(path.join(unpack, 'bin/commanderd')).mode & 0o100);
    } finally {
      for (const dir of [a, b, unpack]) fs.rmSync(dir, { recursive: true, force: true });
    }
  }
);

buildTest('native artifact accepts pinned zig provenance without a container image', () => {
  const nativeTarget = target();
  if (!nativeTarget) return;
  const sha = run('git', ['rev-parse', 'HEAD']).stdout.trim();
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-native-zig-'));
  const unpack = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-native-zig-unpack-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-native-zig-home-'));
  try {
    const built = buildNativeZig(sha, out, nativeTarget);
    let result = run('tar', ['-xzf', built.artifact, '-C', unpack]);
    assert.equal(result.status, 0, result.stderr);
    const manifest = JSON.parse(
      fs.readFileSync(path.join(unpack, 'release-manifest.json'), 'utf8')
    );
    assert.equal(manifest.native_build_backend, 'zig');
    assert.equal(manifest.native_build_image, null);
    assert.equal(manifest.native_zig_version, '0.16.0');
    assert.equal(manifest.native_cargo_zigbuild_version, '0.23.4');
    assert.equal(manifest.native_zig_target, `${nativeTarget}.2.36`);
    result = run(
      'bash',
      [
        'deploy/linux/install-artifact.sh',
        `--artifact=${built.artifact}`,
        `--sha256=${built.hash}`,
        `--expected-sha=${sha}`,
        '--require-native',
      ],
      { HOME: home }
    );
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^native_build_backend=zig$/m);
  } finally {
    for (const dir of [out, unpack, home]) fs.rmSync(dir, { recursive: true, force: true });
  }
});

buildTest(
  'host-built native artifact stays usable for local verification but is rejected by strict cutover',
  () => {
    const nativeTarget = target();
    if (!nativeTarget) return;
    const sha = run('git', ['rev-parse', 'HEAD']).stdout.trim();
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-native-host-'));
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-native-host-home-'));
    try {
      const built = buildNativeHost(sha, out, nativeTarget);
      let result = run(
        'bash',
        [
          'deploy/linux/install-artifact.sh',
          `--artifact=${built.artifact}`,
          `--sha256=${built.hash}`,
        ],
        { HOME: home }
      );
      assert.equal(result.status, 0, result.stderr);
      assert.match(result.stdout, /^native_build_backend=host$/m);
      result = run(
        'bash',
        [
          'deploy/linux/install-artifact.sh',
          `--artifact=${built.artifact}`,
          `--sha256=${built.hash}`,
          '--require-native',
        ],
        { HOME: home }
      );
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /host-built native artifact lacks pinned build provenance/);
    } finally {
      for (const dir of [out, home]) fs.rmSync(dir, { recursive: true, force: true });
    }
  }
);

buildTest('native artifact rejects incomplete zig provenance', () => {
  const nativeTarget = target();
  if (!nativeTarget) return;
  const sha = run('git', ['rev-parse', 'HEAD']).stdout.trim();
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-native-zig-bad-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-native-zig-bad-home-'));
  try {
    const built = buildNativeZig(sha, out, nativeTarget, { COMMANDER_NATIVE_ZIG_VERSION: '' });
    const result = run(
      'bash',
      [
        'deploy/linux/install-artifact.sh',
        `--artifact=${built.artifact}`,
        `--sha256=${built.hash}`,
        '--require-native',
      ],
      { HOME: home }
    );
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /pinned zig version provenance/);
  } finally {
    for (const dir of [out, home]) fs.rmSync(dir, { recursive: true, force: true });
  }
});

buildTest('native activation preserves config and points through current symlink', () => {
  const nativeTarget = target();
  if (!nativeTarget) return;
  const sha = run('git', ['rev-parse', 'HEAD']).stdout.trim();
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-native-install-art-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-native-install-home-'));
  try {
    const built = installerArtifact(sha, out, nativeTarget);
    const configRoot = path.join(home, '.config', 'chefgroep-commander');
    fs.mkdirSync(configRoot, { recursive: true });
    fs.writeFileSync(
      path.join(configRoot, 'env'),
      'KEEP_ME=yes\n\nCOMMANDER_PORT=19999\nCOMMANDER_COMMANDERD_BIN=/stale/path\n',
      { mode: 0o600 }
    );
    const result = run(
      'bash',
      [
        'deploy/linux/install-artifact.sh',
        `--artifact=${built.artifact}`,
        `--sha256=${built.hash}`,
        `--expected-sha=${sha}`,
        '--require-native',
        '--apply',
        '--activate',
      ],
      {
        HOME: home,
        XDG_CONFIG_HOME: path.join(home, '.config'),
      }
    );
    assert.equal(result.status, 0, result.stderr);
    const env = fs.readFileSync(path.join(configRoot, 'env'), 'utf8');
    const values = Object.fromEntries(
      env
        .split(/\r?\n/)
        .filter((line) => line.includes('='))
        .map((line) => line.split(/=(.*)/s).slice(0, 2))
    );
    assert.match(env, /^KEEP_ME=yes\n\nCOMMANDER_PORT=19999\n/);
    assert.equal(values.KEEP_ME, 'yes');
    assert.equal(values.COMMANDER_PORT, '19999');
    assert.equal(
      values.COMMANDER_JOBS_DIR,
      path.join(home, '.local/state/chefgroep-commander/jobs')
    );
    assert.match(values.COMMANDER_DEVICE_ID, /^dev_[a-f0-9]{32}$/);
    assert.equal(
      values.COMMANDER_COMMANDERD_BIN,
      path.join(home, '.local/share/chefgroep-commander/current/bin/commanderd')
    );
    assert.doesNotMatch(env, /\/stale\/path/);
    assert.ok(
      fs.statSync(path.join(home, '.local/share/chefgroep-commander/current/bin/commanderd')).mode &
        0o100
    );
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
});

buildTest('cutover rejects native artifact above host GLIBC and loader-unusable binary', () => {
  const nativeTarget = target();
  if (!nativeTarget) return;
  const sha = run('git', ['rev-parse', 'HEAD']).stdout.trim();
  const glibcOut = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-glibc-art-'));
  const loaderOut = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-loader-art-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-compat-home-'));
  try {
    let built = buildNative(sha, glibcOut, nativeTarget, undefined, '99.99');
    let result = run(
      'bash',
      [
        'deploy/linux/install-artifact.sh',
        `--artifact=${built.artifact}`,
        `--sha256=${built.hash}`,
        '--require-native',
      ],
      { HOME: home }
    );
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /glibc requirement exceeds host compatibility/);

    built = buildNative(
      sha,
      loaderOut,
      nativeTarget,
      '#!/bin/sh\necho loader-failed >&2\nexit 1\n'
    );
    result = run(
      'bash',
      [
        'deploy/linux/install-artifact.sh',
        `--artifact=${built.artifact}`,
        `--sha256=${built.hash}`,
      ],
      { HOME: home }
    );
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /native commanderd startup probe failed/);
    assert.doesNotMatch(result.stderr, /loader-failed/);
  } finally {
    for (const dir of [glibcOut, loaderOut, home]) fs.rmSync(dir, { recursive: true, force: true });
  }
});

buildTest('cutover rejects source-only and wrong-target artifacts', () => {
  const nativeTarget = target();
  if (!nativeTarget) return;
  const sha = run('git', ['rev-parse', 'HEAD']).stdout.trim();
  const source = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-source-art-'));
  const wrong = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-wrong-art-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-art-home-'));
  try {
    let result = run('bash', ['scripts/build-release-artifact.sh', sha, source]);
    assert.equal(result.status, 0, result.stderr);
    let info = artifactInfo(source);
    result = run(
      'bash',
      [
        'deploy/linux/install-artifact.sh',
        `--artifact=${info.artifact}`,
        `--sha256=${info.hash}`,
        '--require-native',
      ],
      { HOME: home }
    );
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /native artifact required/);

    const wrongTarget =
      nativeTarget === 'x86_64-unknown-linux-gnu'
        ? 'aarch64-unknown-linux-gnu'
        : 'x86_64-unknown-linux-gnu';
    info = buildNative(sha, wrong, wrongTarget);
    result = run(
      'bash',
      [
        'deploy/linux/install-artifact.sh',
        `--artifact=${info.artifact}`,
        `--sha256=${info.hash}`,
        '--require-native',
      ],
      { HOME: home }
    );
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /native target mismatch/);
  } finally {
    for (const dir of [source, wrong, home]) fs.rmSync(dir, { recursive: true, force: true });
  }
});

buildTest(
  'native install fail-closes when an existing source-only release directory lacks commanderd',
  () => {
    const nativeTarget = target();
    if (!nativeTarget) return;
    const sha = run('git', ['rev-parse', 'HEAD']).stdout.trim();
    const sourceOut = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-source-release-'));
    const nativeOut = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-native-release-'));
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-release-home-'));
    const configRoot = path.join(home, '.config');
    try {
      let result = run('bash', ['scripts/build-release-artifact.sh', sha, sourceOut]);
      assert.equal(result.status, 0, result.stderr);
      const source = artifactInfo(sourceOut);
      result = run(
        'bash',
        [
          'deploy/linux/install-artifact.sh',
          `--artifact=${source.artifact}`,
          `--sha256=${source.hash}`,
          '--apply',
          '--activate',
        ],
        {
          HOME: home,
          XDG_CONFIG_HOME: configRoot,
        }
      );
      assert.equal(result.status, 0, result.stderr);

      const native = installerArtifact(sha, nativeOut, nativeTarget);
      result = run(
        'bash',
        [
          'deploy/linux/install-artifact.sh',
          `--artifact=${native.artifact}`,
          `--sha256=${native.hash}`,
          '--require-native',
          '--apply',
        ],
        {
          HOME: home,
          XDG_CONFIG_HOME: configRoot,
        }
      );
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /without native binary/);
    } finally {
      for (const dir of [sourceOut, nativeOut, home])
        fs.rmSync(dir, { recursive: true, force: true });
    }
  }
);

buildTest('source install fail-closes when the same SHA is already staged as native', () => {
  const nativeTarget = target();
  if (!nativeTarget) return;
  const sha = run('git', ['rev-parse', 'HEAD']).stdout.trim();
  const nativeOut = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-native-release-'));
  const sourceOut = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-source-release-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-release-home-'));
  const configRoot = path.join(home, '.config');
  try {
    const native = installerArtifact(sha, nativeOut, nativeTarget);
    let result = run(
      'bash',
      [
        'deploy/linux/install-artifact.sh',
        `--artifact=${native.artifact}`,
        `--sha256=${native.hash}`,
        '--require-native',
        '--apply',
        '--activate',
      ],
      {
        HOME: home,
        XDG_CONFIG_HOME: configRoot,
      }
    );
    assert.equal(result.status, 0, result.stderr);
    const envFile = path.join(configRoot, 'chefgroep-commander', 'env');
    const before = fs.readFileSync(envFile, 'utf8');
    assert.match(before, /^COMMANDER_COMMANDERD_BIN=/m);

    result = run('bash', ['scripts/build-release-artifact.sh', sha, sourceOut]);
    assert.equal(result.status, 0, result.stderr);
    const source = artifactInfo(sourceOut);
    result = run(
      'bash',
      [
        'deploy/linux/install-artifact.sh',
        `--artifact=${source.artifact}`,
        `--sha256=${source.hash}`,
        '--apply',
        '--activate',
      ],
      {
        HOME: home,
        XDG_CONFIG_HOME: configRoot,
      }
    );
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /exists with native binary/);
    assert.equal(fs.readFileSync(envFile, 'utf8'), before);
  } finally {
    for (const dir of [nativeOut, sourceOut, home])
      fs.rmSync(dir, { recursive: true, force: true });
  }
});

buildTest(
  'source fallback removes native env and rollback to native restores current-symlink path',
  () => {
    const nativeTarget = target();
    if (!nativeTarget) return;
    const nativeSha = run('git', ['rev-parse', 'HEAD']).stdout.trim();
    const tree = run('git', ['rev-parse', 'HEAD^{tree}']).stdout.trim();
    const synthetic = run(
      'git',
      ['commit-tree', tree, '-p', nativeSha, '-m', 'source fallback fixture'],
      {
        GIT_AUTHOR_NAME: 'Commander Test',
        GIT_AUTHOR_EMAIL: 'commander-test@example.invalid',
        GIT_COMMITTER_NAME: 'Commander Test',
        GIT_COMMITTER_EMAIL: 'commander-test@example.invalid',
        GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
        GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z',
      }
    );
    assert.equal(synthetic.status, 0, synthetic.stderr);
    const sourceSha = synthetic.stdout.trim();
    const nativeOut = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-rollback-native-'));
    const sourceOut = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-rollback-source-'));
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-rollback-home-'));
    const installRoot = path.join(home, '.local/share/chefgroep-commander');
    const configRoot = path.join(home, '.config');
    try {
      const native = installerArtifact(nativeSha, nativeOut, nativeTarget);
      let result = run(
        'bash',
        [
          'deploy/linux/install-artifact.sh',
          `--artifact=${native.artifact}`,
          `--sha256=${native.hash}`,
          '--require-native',
          '--apply',
          '--activate',
        ],
        {
          HOME: home,
          XDG_CONFIG_HOME: configRoot,
        }
      );
      assert.equal(result.status, 0, result.stderr);
      let env = fs.readFileSync(path.join(configRoot, 'chefgroep-commander', 'env'), 'utf8');
      assert.match(env, /^COMMANDER_COMMANDERD_BIN=/m);

      result = run('bash', ['scripts/build-release-artifact.sh', sourceSha, sourceOut]);
      assert.equal(result.status, 0, result.stderr);
      const source = artifactInfo(sourceOut);
      result = run(
        'bash',
        [
          'deploy/linux/install-artifact.sh',
          `--artifact=${source.artifact}`,
          `--sha256=${source.hash}`,
          '--apply',
          '--activate',
        ],
        {
          HOME: home,
          XDG_CONFIG_HOME: configRoot,
        }
      );
      assert.equal(result.status, 0, result.stderr);
      env = fs.readFileSync(path.join(configRoot, 'chefgroep-commander', 'env'), 'utf8');
      assert.doesNotMatch(env, /^COMMANDER_COMMANDERD_BIN=/m);
      assert.equal(path.basename(fs.realpathSync(path.join(installRoot, 'previous'))), nativeSha);

      result = run('bash', ['deploy/linux/rollback.sh', '--to=previous', '--apply'], {
        HOME: home,
        XDG_CONFIG_HOME: configRoot,
      });
      assert.equal(result.status, 0, result.stderr);
      assert.equal(path.basename(fs.realpathSync(path.join(installRoot, 'current'))), nativeSha);
      env = fs.readFileSync(path.join(configRoot, 'chefgroep-commander', 'env'), 'utf8');
      assert.match(
        env,
        new RegExp(
          `^COMMANDER_COMMANDERD_BIN=${installRoot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/current/bin/commanderd$`,
          'm'
        )
      );
    } finally {
      for (const dir of [nativeOut, sourceOut, home])
        fs.rmSync(dir, { recursive: true, force: true });
    }
  }
);

test('artifact workflow is locked to exact-head native build and strict installer verification', () => {
  const workflow = fs.readFileSync('.github/workflows/release-artifact.yml', 'utf8');
  const builder = fs.readFileSync('scripts/build-native-release-artifact.sh', 'utf8');
  assert.match(workflow, /build-native-release-artifact\.sh "\$SOURCE_SHA" dist-a/);
  assert.match(workflow, /build-native-release-artifact\.sh "\$SOURCE_SHA" dist-b/);
  const buildStep = workflow
    .split('- name: Build exact-head native runtime artifact twice')[1]
    ?.split('- name:')[0];
  assert.match(buildStep, /COMMANDER_RUNTIME_DEPS_CACHE: '0'/);
  assert.match(builder, /COMMANDER_RUNTIME_DEPS_CACHE=0 \\\nCOMMANDER_NATIVE_BINARY=/);
  // Every build event uses the pinned Zig backend on the ephemeral OCI pool;
  // the container build image lane is retired with the publisher-host builds.
  assert.match(workflow, /^          COMMANDER_NATIVE_BUILD_IMAGE: ''\s*$/m);
  assert.match(
    workflow,
    /COMMANDER_NATIVE_ZIG_TARGET: \$\{\{ format\('\{0\}\.2\.36', matrix\.target\) \}\}/
  );
  assert.match(workflow, /COMMANDER_NATIVE_GLIBC_MAX: '2\.36'/);
  assert.match(workflow, /commander-ci-oci/);
  assert.match(workflow, /group: commander-release-publisher/);
  assert.doesNotMatch(workflow, /heavy, artifact-builder/);
  assert.match(workflow, /--require-native/);
  assert.match(workflow, /install-artifact\.sh/);
  assert.match(
    workflow,
    /if: github\.event_name == 'workflow_dispatch' && inputs\.release_tag != ''/
  );
  assert.match(workflow, /release_tag:\n\s+description:/);
  assert.match(workflow, /RELEASE_TAG: \$\{\{ inputs\.release_tag \|\| '' \}\}/);
  assert.match(workflow, /git checkout --detach "\$SOURCE_SHA"/);
  // Trust the protected main dispatch; a tag cannot run scripts before ancestry validation.
  assert.match(workflow, /ref: \$\{\{ github\.sha \}\}/);
  assert.match(workflow, /git merge-base --is-ancestor "\$SOURCE_SHA" "\$DISPATCH_SHA"/);
  const trustedPublisher = workflow.split('\n  publish:\n')[1] || '';
  const mainCheckout = trustedPublisher.indexOf('ref: ${{ github.sha }}');
  const ancestryLatch = trustedPublisher.indexOf(
    'git merge-base --is-ancestor "$SOURCE_SHA" "$DISPATCH_SHA"'
  );
  const tagCheckout = trustedPublisher.indexOf('git checkout --detach "$SOURCE_SHA"');
  assert.ok(mainCheckout >= 0 && mainCheckout < ancestryLatch && ancestryLatch < tagCheckout);
  assert.match(workflow, /check-release-publish-gates\.mjs/);
  // Main and tag pushes have no duplicate release build. The explicit
  // dispatch validates the immutable source before either target is queued.
  assert.doesNotMatch(workflow, /^  push:/m);
  const preflight = workflow.split('\n  preflight:\n')[1]?.split('\n  build:\n')[0];
  assert.ok(preflight);
  assert.match(preflight, /bash scripts\/check-release-readiness\.sh/);
  assert.match(preflight, /rev-parse --verify "refs\/tags\/\$\{RELEASE_TAG\}\^\{commit\}"/);
  assert.match(preflight, /echo "source_sha=\$SOURCE_SHA" >> "\$GITHUB_OUTPUT"/);
  const build = workflow.split('\n  build:\n')[1]?.split('\n  publish:\n')[0];
  assert.match(build, /needs: \[preflight\]/);
  assert.match(build, /ref: \$\{\{ needs\.preflight\.outputs\.source_sha \}\}/);
  assert.match(build, /test "\$\(git rev-parse 'HEAD\^\{commit\}'\)" = "\$SOURCE_SHA"/);
  assert.match(workflow, /Resolve commit identity/);
  assert.match(workflow, /github\.event\.pull_request\.head\.sha \|\| github\.sha/);
  assert.match(workflow, /\^v\[0-9\]\+\\\.\[0-9\]\+\\\.\[0-9\]\+\$/);
  assert.match(workflow, /tag is not v<semver>/);
  assert.match(workflow, /SOURCE_SHA: \$\{\{ needs\.preflight\.outputs\.source_sha \}\}/);
  assert.doesNotMatch(workflow, /rev-parse "[^"\n]*\$\{\{/);
  assert.match(workflow, /rev-parse "refs\/tags\/\$\{RELEASE_TAG\}\^\{commit\}"/);
  assert.match(workflow, /--commit="\$SOURCE_SHA"/);
  assert.match(workflow, /--main-ref="\$MAIN_SHA"/);
  assert.doesNotMatch(workflow, /if ! git rev-parse --verify origin\/main/);
  assert.doesNotMatch(workflow, /http\.extraheader=AUTHORIZATION: bearer/);
  assert.match(workflow, /write-release-notes\.mjs/);
  assert.equal(workflow.includes('SOURCE_REF'), false);
  assert.equal(workflow.includes('COMMIT='), false);
  assert.equal(workflow.includes('Reject non-semver tags before native build'), false);
  assert.ok(build.indexOf('Resolve commit identity') < build.indexOf('actions/setup-node'));
  assert.ok(
    workflow.indexOf('Resolve commit identity') <
      workflow.indexOf('build-native-release-artifact.sh')
  );
  assert.match(builder, /git -C "\$ROOT" archive "\$SHA"/);
  assert.match(builder, /cargo build[^\n]*--release --locked -p commanderd/);
  assert.match(builder, /native build image must be pinned by sha256 digest/);
  assert.match(builder, /"\$OBJDUMP" -T/);
  assert.match(builder, /above supported GLIBC_/);
  assert.match(builder, /--remap-path-prefix/);
});

buildTest('artifact builder normalizes symbolic refs to immutable git SHA', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-symbolic-art-'));
  const unpack = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-symbolic-unpack-'));
  try {
    const result = run('bash', ['scripts/build-release-artifact.sh', 'HEAD', out]);
    assert.equal(result.status, 0, result.stderr);
    const info = artifactInfo(out);
    const extract = run('tar', ['-xzf', info.artifact, '-C', unpack]);
    assert.equal(extract.status, 0, extract.stderr);
    const manifest = JSON.parse(
      fs.readFileSync(path.join(unpack, 'release-manifest.json'), 'utf8')
    );
    assert.match(manifest.git_sha, /^[0-9a-f]{40}$/);
    assert.equal(manifest.git_sha, run('git', ['rev-parse', 'HEAD']).stdout.trim());
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
    fs.rmSync(unpack, { recursive: true, force: true });
  }
});

test('env rewrite is atomic, preserves blank lines, and named manifest fields ignore extra stdout', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-env-rewrite-'));
  try {
    const file = path.join(dir, 'env');
    fs.writeFileSync(
      file,
      'KEEP_ME=yes\n\nCOMMANDER_PORT=19999\nCOMMANDER_COMMANDERD_BIN=/stale\n',
      { mode: 0o600 }
    );
    let result = run(process.execPath, [
      'deploy/linux/rewrite-commander-env.mjs',
      file,
      'native',
      '/unit/current/bin/commanderd',
    ]);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(
      fs.readFileSync(file, 'utf8'),
      'KEEP_ME=yes\n\nCOMMANDER_PORT=19999\nCOMMANDER_COMMANDERD_BIN=/unit/current/bin/commanderd\n'
    );
    const manifest = path.join(dir, 'release-manifest.json');
    fs.writeFileSync(
      manifest,
      `${JSON.stringify(
        {
          schema_version: 2,
          product: 'chefgroep-commander',
          git_sha: 'a'.repeat(40),
          artifact_format: 'runtime-native-tar-gzip-v2',
          native_target: 'x86_64-unknown-linux-gnu',
          commanderd_path: 'bin/commanderd',
          commanderd_sha256: 'b'.repeat(64),
        },
        null,
        2
      )}\n`
    );
    result = run(process.execPath, ['deploy/linux/read-release-manifest.mjs', manifest]);
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /^schema_version=2$/m);
    assert.match(result.stdout, /^git_sha=a{40}$/m);
    assert.match(result.stdout, /^profile=native$/m);
    const installer = fs.readFileSync('deploy/linux/install-artifact.sh', 'utf8');
    const rollback = fs.readFileSync('deploy/linux/rollback.sh', 'utf8');
    assert.match(installer, /rewrite-commander-env\.mjs/);
    assert.match(installer, /read-release-manifest\.mjs/);
    assert.match(installer, /\[\[ "\$line" == \*=\* \]\] \|\| continue/);
    assert.doesNotMatch(installer, /filter\(Boolean\)/);
    assert.doesNotMatch(installer, /META\[@\] -eq 6/);
    assert.match(rollback, /rewrite-commander-env\.mjs/);
    assert.doesNotMatch(rollback, /filter\(Boolean\)/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

buildTest('same-SHA native reuse fail-closes when staged commanderd digest diverges', () => {
  const nativeTarget = target();
  if (!nativeTarget) return;
  const sha = run('git', ['rev-parse', 'HEAD']).stdout.trim();
  const firstOut = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-reuse-a-'));
  const secondOut = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-reuse-b-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-reuse-home-'));
  const configRoot = path.join(home, '.config');
  try {
    const first = buildNative(
      sha,
      firstOut,
      nativeTarget,
      '#!/bin/sh\necho \"usage: commanderd fake-a\" >&2\nexit 2\n'
    );
    let result = run(
      'bash',
      [
        'deploy/linux/install-artifact.sh',
        `--artifact=${first.artifact}`,
        `--sha256=${first.hash}`,
        '--require-native',
        '--apply',
      ],
      {
        HOME: home,
        XDG_CONFIG_HOME: configRoot,
      }
    );
    assert.equal(result.status, 0, result.stderr);

    const second = buildNative(
      sha,
      secondOut,
      nativeTarget,
      '#!/bin/sh\necho \"usage: commanderd fake-b\" >&2\nexit 2\n'
    );
    assert.notEqual(first.hash, second.hash);
    result = run(
      'bash',
      [
        'deploy/linux/install-artifact.sh',
        `--artifact=${second.artifact}`,
        `--sha256=${second.hash}`,
        '--require-native',
        '--apply',
      ],
      {
        HOME: home,
        XDG_CONFIG_HOME: configRoot,
      }
    );
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /staged native commanderd sha256 mismatch/);
  } finally {
    for (const dir of [firstOut, secondOut, home]) fs.rmSync(dir, { recursive: true, force: true });
  }
});

buildTest(
  'concurrent same-SHA creation never nests a losing temp tree into the immutable release',
  () => {
    const nativeTarget = target();
    if (!nativeTarget) return;
    const sha = run('git', ['rev-parse', 'HEAD']).stdout.trim();
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-race-out-'));
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-race-home-'));
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-race-bin-'));
    const configRoot = path.join(home, '.config');
    try {
      const built = installerArtifact(sha, out, nativeTarget);
      fs.writeFileSync(
        path.join(bin, 'mv'),
        `#!/bin/sh
last=''
prev=''
for arg in "$@"; do prev="$last"; last="$arg"; done
case "$prev" in
  */releases/.*.tmp.*)
    if [ ! -e "$last" ]; then cp -a "$prev" "$last"; fi
    exit 1
    ;;
esac
exec /usr/bin/mv "$@"
`,
        { mode: 0o700 }
      );
      const result = run(
        'bash',
        [
          'deploy/linux/install-artifact.sh',
          `--artifact=${built.artifact}`,
          `--sha256=${built.hash}`,
          '--require-native',
          '--apply',
        ],
        {
          HOME: home,
          XDG_CONFIG_HOME: configRoot,
          PATH: `${bin}:${process.env.PATH}`,
        }
      );
      assert.equal(result.status, 0, result.stderr);
      const release = path.join(home, '.local', 'share', 'chefgroep-commander', 'releases', sha);
      assert.equal(
        fs.readdirSync(release).some((name) => name.startsWith(`.${sha}.tmp.`)),
        false
      );
    } finally {
      for (const dir of [out, home, bin]) fs.rmSync(dir, { recursive: true, force: true });
    }
  }
);
buildTest('failed same-SHA staging removes its losing temporary release tree', () => {
  const nativeTarget = target();
  if (!nativeTarget) return;
  const sha = run('git', ['rev-parse', 'HEAD']).stdout.trim();
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-stage-fail-out-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-stage-fail-home-'));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-stage-fail-bin-'));
  const configRoot = path.join(home, '.config');
  try {
    const built = installerArtifact(sha, out, nativeTarget);
    fs.writeFileSync(
      path.join(bin, 'mv'),
      `#!/bin/sh
last=''
prev=''
for arg in "$@"; do prev="$last"; last="$arg"; done
case "$prev" in
  */releases/.*.tmp.*) exit 1 ;;
esac
exec /usr/bin/mv "$@"
`,
      { mode: 0o700 }
    );
    const result = run(
      'bash',
      [
        'deploy/linux/install-artifact.sh',
        `--artifact=${built.artifact}`,
        `--sha256=${built.hash}`,
        '--require-native',
        '--apply',
      ],
      {
        HOME: home,
        XDG_CONFIG_HOME: configRoot,
        PATH: `${bin}:${process.env.PATH}`,
      }
    );
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /failed to publish immutable release/);
    const releases = path.join(home, '.local', 'share', 'chefgroep-commander', 'releases');
    assert.deepEqual(
      fs.readdirSync(releases).filter((name) => name.startsWith(`.${sha}.tmp.`)),
      []
    );
    assert.equal(fs.existsSync(path.join(releases, sha)), false);
    assert.equal(fs.existsSync(path.join(releases, `${sha}.artifact.sha256`)), false);
  } finally {
    for (const dir of [out, home, bin]) fs.rmSync(dir, { recursive: true, force: true });
  }
});

buildTest(
  'same-SHA native reuse rejects release-tree provenance divergence even when commanderd matches',
  () => {
    const nativeTarget = target();
    if (!nativeTarget) return;
    const sha = run('git', ['rev-parse', 'HEAD']).stdout.trim();
    const firstOut = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-tree-reuse-a-'));
    const secondOut = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-tree-reuse-b-'));
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-tree-reuse-home-'));
    const configRoot = path.join(home, '.config');
    try {
      const binary = fakeBinary(firstOut);
      let result = run('bash', ['scripts/build-release-artifact.sh', sha, firstOut], {
        COMMANDER_NATIVE_BINARY: binary,
        COMMANDER_NATIVE_TARGET: nativeTarget,
        COMMANDER_RUSTC_VERSION: 'rustc test',
        COMMANDER_CARGO_VERSION: 'cargo test',
        COMMANDER_GLIBC_REQUIRED: '2.17',
        COMMANDER_NATIVE_BUILD_BACKEND: 'container',
        COMMANDER_NATIVE_BUILD_IMAGE: `rust:first@sha256:${'a'.repeat(64)}`,
      });
      assert.equal(result.status, 0, result.stderr);
      const first = artifactInfo(firstOut);
      result = run(
        'bash',
        [
          'deploy/linux/install-artifact.sh',
          `--artifact=${first.artifact}`,
          `--sha256=${first.hash}`,
          '--require-native',
          '--apply',
        ],
        { HOME: home, XDG_CONFIG_HOME: configRoot }
      );
      assert.equal(result.status, 0, result.stderr);

      const secondBinary = fakeBinary(secondOut);
      fs.writeFileSync(secondBinary, fs.readFileSync(binary));
      fs.chmodSync(secondBinary, 0o755);
      result = run('bash', ['scripts/build-release-artifact.sh', sha, secondOut], {
        COMMANDER_NATIVE_BINARY: secondBinary,
        COMMANDER_NATIVE_TARGET: nativeTarget,
        COMMANDER_RUSTC_VERSION: 'rustc test',
        COMMANDER_CARGO_VERSION: 'cargo test',
        COMMANDER_GLIBC_REQUIRED: '2.17',
        COMMANDER_NATIVE_BUILD_BACKEND: 'container',
        COMMANDER_NATIVE_BUILD_IMAGE: `rust:second@sha256:${'b'.repeat(64)}`,
      });
      assert.equal(result.status, 0, result.stderr);
      const second = artifactInfo(secondOut);
      assert.notEqual(first.hash, second.hash);
      result = run(
        'bash',
        [
          'deploy/linux/install-artifact.sh',
          `--artifact=${second.artifact}`,
          `--sha256=${second.hash}`,
          '--require-native',
          '--apply',
        ],
        { HOME: home, XDG_CONFIG_HOME: configRoot }
      );
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /staged release tree differs/);
    } finally {
      for (const dir of [firstOut, secondOut, home])
        fs.rmSync(dir, { recursive: true, force: true });
    }
  }
);

buildTest('same-SHA native reuse rejects permission drift in an existing native release', () => {
  const nativeTarget = target();
  if (!nativeTarget) return;
  const sha = run('git', ['rev-parse', 'HEAD']).stdout.trim();
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-mode-reuse-out-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-mode-reuse-home-'));
  const configRoot = path.join(home, '.config');
  try {
    const built = installerArtifact(sha, out, nativeTarget);
    let result = run(
      'bash',
      [
        'deploy/linux/install-artifact.sh',
        `--artifact=${built.artifact}`,
        `--sha256=${built.hash}`,
        '--require-native',
        '--apply',
      ],
      { HOME: home, XDG_CONFIG_HOME: configRoot }
    );
    assert.equal(result.status, 0, result.stderr);

    const releaseBinary = path.join(
      home,
      '.local',
      'share',
      'chefgroep-commander',
      'releases',
      sha,
      'bin',
      'commanderd'
    );
    fs.chmodSync(releaseBinary, 0o777);

    result = run(
      'bash',
      [
        'deploy/linux/install-artifact.sh',
        `--artifact=${built.artifact}`,
        `--sha256=${built.hash}`,
        '--require-native',
        '--apply',
      ],
      { HOME: home, XDG_CONFIG_HOME: configRoot }
    );
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /release tree permissions differ/);
  } finally {
    for (const dir of [out, home]) fs.rmSync(dir, { recursive: true, force: true });
  }
});

buildTest('same-SHA native reuse fails closed when metadata traversal is incomplete', () => {
  const nativeTarget = target();
  if (!nativeTarget) return;
  const sha = run('git', ['rev-parse', 'HEAD']).stdout.trim();
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-walk-out-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-walk-home-'));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-walk-bin-'));
  try {
    const built = installerArtifact(sha, out, nativeTarget);
    const args = [
      'deploy/linux/install-artifact.sh',
      `--artifact=${built.artifact}`,
      `--sha256=${built.hash}`,
      '--require-native',
      '--apply',
    ];
    const env = { HOME: home, XDG_CONFIG_HOME: path.join(home, '.config') };
    const installed = run('bash', args, env);
    assert.equal(installed.status, 0, installed.stderr);
    const binary = path.join(
      home,
      '.local/share/chefgroep-commander/releases',
      sha,
      'bin/commanderd'
    );
    const original = fs.readFileSync(binary);
    fs.writeFileSync(
      path.join(bin, 'find'),
      `#!/bin/sh
for arg do
  if [ "$arg" = "-printf" ]; then
    printf 'incomplete\\000'
    exit 1
  fi
done
exec /usr/bin/find "$@"
`,
      { mode: 0o755 }
    );
    const rejected = run('bash', args, { ...env, PATH: `${bin}:${process.env.PATH}` });
    assert.notEqual(rejected.status, 0);
    assert.match(rejected.stderr, /release tree permissions differ/);
    assert.deepEqual(fs.readFileSync(binary), original);
  } finally {
    for (const dir of [out, home, bin]) fs.rmSync(dir, { recursive: true, force: true });
  }
});

buildTest('same-SHA native reuse rejects permission swaps between existing release files', () => {
  const nativeTarget = target();
  if (!nativeTarget) return;
  const sha = run('git', ['rev-parse', 'HEAD']).stdout.trim();
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-mode-swap-out-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-mode-swap-home-'));
  const configRoot = path.join(home, '.config');
  try {
    const built = installerArtifact(sha, out, nativeTarget);
    let result = run(
      'bash',
      [
        'deploy/linux/install-artifact.sh',
        `--artifact=${built.artifact}`,
        `--sha256=${built.hash}`,
        '--require-native',
        '--apply',
      ],
      { HOME: home, XDG_CONFIG_HOME: configRoot }
    );
    assert.equal(result.status, 0, result.stderr);

    const releaseRoot = path.join(home, '.local', 'share', 'chefgroep-commander', 'releases', sha);
    const executable = path.join(releaseRoot, 'deploy', 'linux', 'doctor.sh');
    const service = path.join(releaseRoot, 'deploy', 'linux', 'chefgroep-commander.service');
    const executableMode = fs.statSync(executable).mode & 0o777;
    const serviceMode = fs.statSync(service).mode & 0o777;
    assert.notEqual(executableMode, serviceMode);
    fs.chmodSync(executable, serviceMode);
    fs.chmodSync(service, executableMode);

    result = run(
      'bash',
      [
        'deploy/linux/install-artifact.sh',
        `--artifact=${built.artifact}`,
        `--sha256=${built.hash}`,
        '--require-native',
        '--apply',
      ],
      { HOME: home, XDG_CONFIG_HOME: configRoot }
    );
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /release tree permissions differ/);
  } finally {
    for (const dir of [out, home]) fs.rmSync(dir, { recursive: true, force: true });
  }
});

buildTest(
  'same-SHA native reuse rejects an on-disk symlink substitution even when bytes match',
  () => {
    const nativeTarget = target();
    if (!nativeTarget) return;
    const sha = run('git', ['rev-parse', 'HEAD']).stdout.trim();
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-symlink-reuse-out-'));
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-symlink-reuse-home-'));
    const configRoot = path.join(home, '.config');
    try {
      const binary = fakeBinary(out);
      let result = run('bash', ['scripts/build-release-artifact.sh', sha, out], {
        COMMANDER_NATIVE_BINARY: binary,
        COMMANDER_NATIVE_TARGET: nativeTarget,
        COMMANDER_RUSTC_VERSION: 'rustc test',
        COMMANDER_CARGO_VERSION: 'cargo test',
        COMMANDER_GLIBC_REQUIRED: '2.17',
        COMMANDER_NATIVE_BUILD_BACKEND: 'container',
        COMMANDER_NATIVE_BUILD_IMAGE: `rust:test@sha256:${'a'.repeat(64)}`,
      });
      assert.equal(result.status, 0, result.stderr);
      const artifact = artifactInfo(out);
      result = run(
        'bash',
        [
          'deploy/linux/install-artifact.sh',
          `--artifact=${artifact.artifact}`,
          `--sha256=${artifact.hash}`,
          '--require-native',
          '--apply',
        ],
        { HOME: home, XDG_CONFIG_HOME: configRoot }
      );
      assert.equal(result.status, 0, result.stderr);

      const releaseFile = path.join(
        home,
        '.local',
        'share',
        'chefgroep-commander',
        'releases',
        sha,
        'deploy',
        'linux',
        'chefgroep-commander.service'
      );
      const external = path.join(home, 'same-service-copy');
      fs.copyFileSync(releaseFile, external);
      fs.rmSync(releaseFile);
      fs.symlinkSync(external, releaseFile);

      result = run(
        'bash',
        [
          'deploy/linux/install-artifact.sh',
          `--artifact=${artifact.artifact}`,
          `--sha256=${artifact.hash}`,
          '--require-native',
          '--apply',
        ],
        { HOME: home, XDG_CONFIG_HOME: configRoot }
      );
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /release tree contains non-regular member/);
    } finally {
      for (const dir of [out, home]) fs.rmSync(dir, { recursive: true, force: true });
    }
  }
);

buildTest(
  'same-SHA native reuse rejects an external hardlink alias even when bytes and modes match',
  () => {
    const nativeTarget = target();
    if (!nativeTarget) return;
    const sha = run('git', ['rev-parse', 'HEAD']).stdout.trim();
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-hardlink-reuse-out-'));
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-hardlink-reuse-home-'));
    const configRoot = path.join(home, '.config');
    try {
      const built = installerArtifact(sha, out, nativeTarget);
      let result = run(
        'bash',
        [
          'deploy/linux/install-artifact.sh',
          `--artifact=${built.artifact}`,
          `--sha256=${built.hash}`,
          '--require-native',
          '--apply',
        ],
        { HOME: home, XDG_CONFIG_HOME: configRoot }
      );
      assert.equal(result.status, 0, result.stderr);

      const releaseFile = path.join(
        home,
        '.local',
        'share',
        'chefgroep-commander',
        'releases',
        sha,
        'deploy',
        'linux',
        'chefgroep-commander.service'
      );
      const external = path.join(home, 'external-service-hardlink');
      fs.linkSync(releaseFile, external);

      result = run(
        'bash',
        [
          'deploy/linux/install-artifact.sh',
          `--artifact=${built.artifact}`,
          `--sha256=${built.hash}`,
          '--require-native',
          '--apply',
        ],
        { HOME: home, XDG_CONFIG_HOME: configRoot }
      );
      assert.notEqual(result.status, 0);
      assert.match(result.stderr, /release tree contains hardlinked file/);
    } finally {
      for (const dir of [out, home]) fs.rmSync(dir, { recursive: true, force: true });
    }
  }
);

buildTest('installer rejects an artifact that contains a symlink member', () => {
  const nativeTarget = target();
  if (!nativeTarget) return;
  const sha = run('git', ['rev-parse', 'HEAD']).stdout.trim();
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-symlink-art-'));
  const unpack = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-symlink-unpack-'));
  const packed = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-symlink-pack-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-symlink-home-'));
  try {
    const built = installerArtifact(sha, out, nativeTarget);
    let result = run('tar', ['-xzf', built.artifact, '-C', unpack]);
    assert.equal(result.status, 0, result.stderr);
    fs.symlinkSync('/tmp/commanderd-evil', path.join(unpack, 'bin', 'commanderd.link'));
    const artifact = path.join(packed, 'evil.tar.gz');
    result = run('tar', ['-czf', artifact, '-C', unpack, '.']);
    assert.equal(result.status, 0, result.stderr);
    const hash = crypto.createHash('sha256').update(fs.readFileSync(artifact)).digest('hex');
    result = run(
      'bash',
      [
        'deploy/linux/install-artifact.sh',
        `--artifact=${artifact}`,
        `--sha256=${hash}`,
        '--require-native',
      ],
      {
        HOME: home,
        XDG_CONFIG_HOME: path.join(home, '.config'),
      }
    );
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /unsafe artifact member|unsafe extracted member/);
  } finally {
    for (const dir of [out, unpack, packed, home]) fs.rmSync(dir, { recursive: true, force: true });
  }
});

buildTest('post-cutover user-service restart preserves native COMMANDER_COMMANDERD_BIN', () => {
  const nativeTarget = target();
  if (!nativeTarget) return;
  const sha = run('git', ['rev-parse', 'HEAD']).stdout.trim();
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-svc-art-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-svc-home-'));
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-svc-bin-'));
  const configRoot = path.join(home, '.config');
  try {
    fs.writeFileSync(path.join(bin, 'systemctl'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    const built = installerArtifact(sha, out, nativeTarget);
    let result = run(
      'bash',
      [
        'deploy/linux/install-artifact.sh',
        `--artifact=${built.artifact}`,
        `--sha256=${built.hash}`,
        '--require-native',
        '--apply',
        '--activate',
      ],
      {
        HOME: home,
        XDG_CONFIG_HOME: configRoot,
      }
    );
    assert.equal(result.status, 0, result.stderr);
    const envFile = path.join(configRoot, 'chefgroep-commander', 'env');
    const before = fs.readFileSync(envFile, 'utf8');
    assert.match(before, /^COMMANDER_COMMANDERD_BIN=/m);

    result = run('bash', ['deploy/linux/install-user-service.sh', '--restart'], {
      HOME: home,
      XDG_CONFIG_HOME: configRoot,
      PATH: `${bin}:${process.env.PATH}`,
    });
    assert.equal(result.status, 0, result.stderr);
    const after = fs.readFileSync(envFile, 'utf8');
    assert.match(after, /^COMMANDER_COMMANDERD_BIN=/m);
    const values = Object.fromEntries(
      after
        .split(/\r?\n/)
        .filter((line) => line.includes('='))
        .map((line) => line.split(/=(.*)/s).slice(0, 2))
    );
    assert.equal(
      values.COMMANDER_COMMANDERD_BIN,
      path.join(home, '.local/share/chefgroep-commander/current/bin/commanderd')
    );
  } finally {
    for (const dir of [out, home, bin]) fs.rmSync(dir, { recursive: true, force: true });
  }
});

buildTest('apply refuses COMMANDER_INSTALL_ROOT that the unit will not exec', () => {
  const nativeTarget = target();
  if (!nativeTarget) return;
  const sha = run('git', ['rev-parse', 'HEAD']).stdout.trim();
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-mismatch-art-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-mismatch-home-'));
  try {
    const built = installerArtifact(sha, out, nativeTarget);
    const result = run(
      'bash',
      [
        'deploy/linux/install-artifact.sh',
        `--artifact=${built.artifact}`,
        `--sha256=${built.hash}`,
        '--require-native',
        '--apply',
      ],
      {
        HOME: home,
        XDG_CONFIG_HOME: path.join(home, '.config'),
        COMMANDER_INSTALL_ROOT: path.join(home, 'elsewhere'),
      }
    );
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /diverges from unit path/);
    assert.equal(fs.existsSync(path.join(home, 'elsewhere')), false);
  } finally {
    fs.rmSync(out, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  }
});

buildTest('installer fixture copies do not share mutable files', () => {
  const nativeTarget = target();
  if (!nativeTarget) return;
  const sha = run('git', ['rev-parse', 'HEAD']).stdout.trim();
  const first = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-fixture-first-'));
  const second = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-fixture-second-'));
  try {
    const a = installerArtifact(sha, first, nativeTarget);
    fs.writeFileSync(a.artifact, 'mutated fixture');
    fs.writeFileSync(a.binary, 'mutated binary');
    fs.writeFileSync(`${a.artifact}.sha256`, 'mutated sidecar');
    const b = installerArtifact(sha, second, nativeTarget);
    const digest = crypto.createHash('sha256').update(fs.readFileSync(b.artifact)).digest('hex');
    assert.equal(digest, b.hash);
    assert.match(fs.readFileSync(b.binary, 'utf8'), /usage: commanderd/);
    assert.match(fs.readFileSync(`${b.artifact}.sha256`, 'utf8'), new RegExp(`^${b.hash} `));
    assert.ok(fs.statSync(b.binary).mode & 0o100);
  } finally {
    for (const dir of [first, second]) fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('native artifact script validates binary presence and architecture', () => {
  const script = 'scripts/build-native-release-artifact.sh';
  if (!fs.existsSync(script)) {
    console.log(`SKIP: ${script} does not exist yet`);
    return;
  }
  const result = run('bash', ['-n', script]);
  assert.equal(result.status, 0, `${script}: ${result.stderr}`);

  const source = fs.readFileSync(script, 'utf8');
  assert.match(source, /commanderd/i);
  assert.match(source, /target.*release/i);
});

test('install-artifact.sh validates release manifest and checksums', () => {
  const source = fs.readFileSync('deploy/linux/install-artifact.sh', 'utf8');
  assert.match(source, /release-manifest|SHA256SUMS/i);
  assert.match(source, /sha256sum.*-c/i);
});

test('install-artifact.sh creates atomic symlink activation', () => {
  const source = fs.readFileSync('deploy/linux/install-artifact.sh', 'utf8');
  assert.match(source, /ln.*sfn|current.*symlink/i);
  assert.match(source, /mv.*current/i);
});

test('install-artifact.sh preserves existing env file', () => {
  const source = fs.readFileSync('deploy/linux/install-artifact.sh', 'utf8');
  assert.match(source, /env.*exists|\[\[.*!.*-f.*env/i);
});

test('install-artifact.sh validates node version requirement', () => {
  const source = fs.readFileSync('deploy/linux/install-artifact.sh', 'utf8');
  assert.match(source, /node.*version|NODE_MAJOR/i);
  assert.match(source, /node>=22/i);
});

test('rollback.sh follows current symlink for native releases', () => {
  const source = fs.readFileSync('deploy/linux/rollback.sh', 'utf8');
  assert.match(source, /current.*symlink|readlink.*current/i);
});

test('install-artifact.sh sets previous symlink before activation', () => {
  const source = fs.readFileSync('deploy/linux/install-artifact.sh', 'utf8');
  assert.match(source, /previous.*symlink|INSTALL_ROOT\/previous/i);
});

test('install-artifact.sh validates git sha from manifest', () => {
  const source = fs.readFileSync('deploy/linux/install-artifact.sh', 'utf8');
  assert.match(source, /git.*sha|release.*git/i);
  assert.match(source, /EXPECTED_SHA/i);
});
