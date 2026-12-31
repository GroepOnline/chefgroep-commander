import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildTest } from '../helpers.mjs';
import {
  root,
  run,
  target,
  artifactInfo,
  buildNative,
  buildNativeZig,
  buildNativeHost,
  composeAlternateObjectDirectories,
} from './native-artifact-helpers.mjs';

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
      assert.equal(manifest.git_sha, sha);
      assert.ok(fs.existsSync(path.join(unpack, 'node_modules')));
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
    assert.equal(manifest.git_sha, built.fixtureSha);
    assert.notEqual(built.fixtureSha, sha);
    const modules = path.join(unpack, 'node_modules');
    assert.deepEqual(
      fs.existsSync(modules)
        ? fs.readdirSync(modules).filter((entry) => entry !== '.package-lock.json')
        : [],
      []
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
        `--expected-sha=${built.fixtureSha}`,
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
          `--expected-sha=${built.fixtureSha}`,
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
          `--expected-sha=${built.fixtureSha}`,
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
        `--expected-sha=${built.fixtureSha}`,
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

test('provenance fixtures preserve inherited alternate object stores', () => {
  const objectDir = composeAlternateObjectDirectories('.git/objects', '/opt/shared-objects');
  assert.equal(
    objectDir,
    `${path.resolve(root, '.git/objects')}${path.delimiter}/opt/shared-objects`
  );

  const relative = composeAlternateObjectDirectories('.git/objects', 'shared-objects');
  assert.equal(
    relative,
    `${path.resolve(root, '.git/objects')}${path.delimiter}${path.resolve(root, 'shared-objects')}`
  );
});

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
  const stageHelper = fs.readFileSync('scripts/ci/stage-release-artifacts.sh', 'utf8');
  const trustedStager = workflow.split('\n  stage:\n')[1]?.split('\n  attest:\n')[0] || '';
  const mainCheckout = trustedStager.indexOf('ref: ${{ github.sha }}');
  const ancestryLatch = trustedStager.indexOf(
    'git merge-base --is-ancestor "$SOURCE_SHA" "$DISPATCH_SHA"'
  );
  const tagCheckout = trustedStager.indexOf('git checkout --detach "$SOURCE_SHA"');
  assert.ok(mainCheckout >= 0 && mainCheckout < ancestryLatch && ancestryLatch < tagCheckout);
  assert.match(stageHelper, /check-release-publish-gates\.mjs/);
  // Main and tag pushes have no duplicate release build. The explicit
  // dispatch validates the immutable source before either target is queued.
  assert.doesNotMatch(workflow, /^  push:/m);
  const preflight = workflow.split('\n  preflight:\n')[1]?.split('\n  build:\n')[0];
  assert.ok(preflight);
  assert.match(preflight, /bash scripts\/check-release-readiness\.sh/);
  assert.match(preflight, /rev-parse --verify "refs\/tags\/\$\{RELEASE_TAG\}\^\{commit\}"/);
  assert.match(preflight, /echo "source_sha=\$SOURCE_SHA" >> "\$GITHUB_OUTPUT"/);
  const build = workflow.split('\n  build:\n')[1]?.split('\n  stage:\n')[0];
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
  assert.match(stageHelper, /--commit="\$SOURCE_SHA"/);
  assert.match(workflow, /--main-ref="\$MAIN_SHA"/);
  assert.doesNotMatch(workflow, /if ! git rev-parse --verify origin\/main/);
  assert.doesNotMatch(workflow, /http\.extraheader=AUTHORIZATION: bearer/);
  assert.match(stageHelper, /write-release-notes\.mjs/);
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
    const extract = run('tar', ['-xzf', info.artifact, '-C', unpack, './release-manifest.json']);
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
