import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const driver = path.resolve('tests/deploy/fixtures/native-exec-driver.sh');
const installer = path.resolve('deploy/linux/install-artifact.sh');

function fakeHost(t, machine, tools = {}) {
  const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-cross-bin-'));
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }));
  fs.writeFileSync(
    path.join(bin, 'uname'),
    `#!/bin/sh\ncase "$1" in -s) echo Linux;; -m) echo ${machine};; esac\n`,
    { mode: 0o755 }
  );
  for (const [name, body] of Object.entries(tools))
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return bin;
}

function helperRun(bin, command, ...args) {
  return spawnSync('/bin/bash', [driver, command, ...args], {
    encoding: 'utf8',
    timeout: 5000,
    env: { PATH: bin },
  });
}

test('same-architecture targets execute directly without qemu', (t) => {
  const bin = fakeHost(t, 'x86_64', { probe: 'echo "direct $*"; exit 2' });
  const result = helperRun(bin, 'native_exec', 'x86_64-unknown-linux-gnu', 'probe', '--flag');
  assert.equal(result.status, 2);
  assert.equal(result.stdout.trim(), 'direct --flag');
  const literal = helperRun(
    bin,
    'native_exec',
    'x86_64-unknown-linux-gnu',
    'probe',
    '$(printf injected)'
  );
  assert.equal(literal.status, 2);
  assert.equal(literal.stdout.trim(), 'direct $(printf injected)');
  assert.equal(
    helperRun(bin, 'native_objdump', 'x86_64-unknown-linux-gnu').stdout.trim(),
    'objdump'
  );
  assert.equal(
    helperRun(bin, 'native_objdump', 'aarch64-unknown-linux-gnu').stdout.trim(),
    'aarch64-linux-gnu-objdump'
  );
  const denied = helperRun(bin, 'eval', 'printf injected');
  assert.equal(denied.status, 2);
  assert.equal(denied.stdout, '');
});

test('foreign targets fail closed without qemu or cross sysroot', (t) => {
  const bare = fakeHost(t, 'x86_64', { probe: 'echo ran; exit 2' });
  let result = helperRun(bare, 'native_exec', 'aarch64-unknown-linux-gnu', 'probe');
  assert.equal(result.status, 127);
  assert.match(result.stderr, /qemu-aarch64 is required/);
  assert.doesNotMatch(result.stdout, /ran/);

  const withQemu = fakeHost(t, 'aarch64', { 'qemu-x86_64': 'echo qemu; exit 2' });
  // Point at a path that cannot exist so the assertion does not depend on the
  // host having a cross sysroot installed at the default location.
  const absent = path.join(withQemu, 'absent-sysroot');
  result = spawnSync(
    '/bin/bash',
    [driver, 'native_exec', 'x86_64-unknown-linux-gnu', '/bin/true'],
    {
      encoding: 'utf8',
      timeout: 5000,
      env: { PATH: withQemu, COMMANDER_NATIVE_CROSS_SYSROOT: absent },
    }
  );
  assert.equal(result.status, 127);
  assert.match(result.stderr, /sysroot is required/);

  result = helperRun(bare, 'native_exec', 'riscv64gc-unknown-linux-gnu', 'probe');
  assert.equal(result.status, 127);
  assert.match(result.stderr, /unsupported native target/);
});

test('foreign targets honor the rootless cross sysroot override', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-cross-sys-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'lib'));
  const bin = fakeHost(t, 'x86_64', { 'qemu-aarch64': 'echo "qemu $*"; exit 2' });
  const run = (env) =>
    spawnSync('/bin/bash', [driver, 'native_exec', 'aarch64-unknown-linux-gnu', 'probe'], {
      encoding: 'utf8',
      timeout: 5000,
      env: { PATH: bin, ...env },
    });
  const missing = run({ COMMANDER_NATIVE_CROSS_SYSROOT: path.join(root, 'absent') });
  assert.equal(missing.status, 127);
  assert.match(missing.stderr, /sysroot is required/);
  assert.doesNotMatch(missing.stdout, /qemu/);
  const overridden = run({ COMMANDER_NATIVE_CROSS_SYSROOT: root });
  assert.equal(overridden.status, 2);
  const escapedRoot = root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  assert.match(overridden.stdout, new RegExp(`qemu -L ${escapedRoot} probe`));
});

test('installer --verify-target is dry-run only and limited to supported triples', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-verify-target-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const artifact = path.join(dir, 'a.tar.gz');
  fs.writeFileSync(artifact, 'x');
  const hash = 'a'.repeat(64);
  const run = (...flags) =>
    spawnSync('bash', [installer, `--artifact=${artifact}`, `--sha256=${hash}`, ...flags], {
      encoding: 'utf8',
      timeout: 5000,
    });
  for (const flags of [['--apply'], ['--activate'], ['--start'], ['--restart']]) {
    const result = run('--verify-target=aarch64-unknown-linux-gnu', ...flags);
    assert.equal(result.status, 2, flags.join(' '));
    assert.match(result.stderr, /dry-run only/);
  }
  const unsupported = run('--verify-target=riscv64gc-unknown-linux-gnu');
  assert.equal(unsupported.status, 2);
  assert.match(unsupported.stderr, /unsupported --verify-target/);
  assert.match(run('--verify-target=aarch64-unknown-linux-gnu').stderr, /artifact sha256 mismatch/);
});

test('release workflow cross-builds aarch64 with pinned zig and publishes every target', () => {
  const workflow = fs.readFileSync('.github/workflows/release-artifact.yml', 'utf8');
  assert.match(workflow, /- arch: X64\n\s+target: x86_64-unknown-linux-gnu\n\s+cross: false/);
  assert.match(workflow, /- arch: X64\n\s+target: aarch64-unknown-linux-gnu\n\s+cross: true/);
  assert.doesNotMatch(workflow, /arch: ARM64/);
  assert.match(workflow, /^          COMMANDER_NATIVE_BUILD_IMAGE: ''\s*$/m);
  assert.match(
    workflow,
    /COMMANDER_NATIVE_ZIG_TARGET: \$\{\{ format\('\{0\}\.2\.36', matrix\.target\) \}\}/
  );
  assert.match(
    workflow,
    /if \[\[ -n "\$COMMANDER_NATIVE_ZIG_TARGET" \]\]; then\n\s+\[\[ "\$\(rustc -V/
  );
  assert.match(workflow, /--require-native --verify-target="\$NATIVE_TARGET"/);
  const stageHelper = fs.readFileSync('scripts/ci/stage-release-artifacts.sh', 'utf8');
  assert.match(workflow, /RELEASE_TARGETS: x86_64-unknown-linux-gnu aarch64-unknown-linux-gnu/);
  assert.match(stageHelper, /-eq \$\{#targets\[@\]\}/);
  const stageStart = workflow.indexOf('\n  stage:');
  const attestStart = workflow.indexOf('\n  attest:');
  const publishStart = workflow.indexOf('\n  publish:');
  assert.notEqual(stageStart, -1, 'stage job header must exist');
  assert.notEqual(attestStart, -1, 'attest job header must exist');
  assert.notEqual(publishStart, -1, 'publish job header must exist');
  assert.ok(
    stageStart < attestStart && attestStart < publishStart,
    'stage, attest, and publish jobs must appear in order'
  );
  const stage = workflow.slice(stageStart, attestStart);
  const attest = workflow.slice(attestStart, publishStart);
  const publish = workflow.slice(publishStart);
  assert.match(attest, /id-token: write\n\s+attestations: write/);
  assert.match(
    stage,
    /Install pinned GitHub CLI\n\s+run: scripts\/ci\/install-ci-tool\.sh gh/,
    'the trusted stager installs the repository-pinned gh CLI before release commands'
  );
  assert.match(
    workflow.slice(stageStart),
    /stage-release-draft\.mjs[\s\S]*actions\/attest-build-provenance@[0-9a-f]{40} # v\d[\s\S]*actions\/attest-build-provenance@[0-9a-f]{40} # v\d[\s\S]*gh attestation verify[\s\S]*updateRelease\(\{ \.\.\.id, draft: false \}\)/,
    'release stays a draft until both tarball and image attestations are generated and verified'
  );
  assert.doesNotMatch(
    workflow.slice(0, attestStart),
    /id-token: write/,
    'build and stage jobs never mint OIDC tokens'
  );
  assert.doesNotMatch(publish, /id-token: write/, 'publish job never mints OIDC tokens');
});

test('runner toolchain bootstrap provisions and verifies the aarch64 cross lane', () => {
  const bootstrap = fs.readFileSync('deploy/ci-runners/bootstrap-runner-toolchain.sh', 'utf8');
  for (const pkg of ['qemu-user', 'binutils-aarch64-linux-gnu', 'libc6-arm64-cross'])
    assert.match(bootstrap, new RegExp(`need\\+=\\(${pkg}\\)`));
  assert.match(
    bootstrap,
    /rustup" target add --toolchain "\$RUST_TOOLCHAIN" aarch64-unknown-linux-gnu/
  );
  assert.match(bootstrap, /FAIL rust target aarch64-unknown-linux-gnu/);
  assert.match(bootstrap, /FAIL aarch64 cross probe tools/);
  assert.match(bootstrap, /runner\) install_runner_archive/);
  assert.match(
    bootstrap,
    /actions-runner-linux-x64-\$RUNNER_VERSION\.tar\.gz/,
    'runner-only provisioning reuses the sha256-pinned archive helper'
  );
  assert.doesNotMatch(
    bootstrap,
    /curl[^|]*\|\s*bash/,
    'runner toolchain bootstrap must never pipe remote installers to bash'
  );
  assert.match(bootstrap, /RUSTUP_INIT_SHA256="[0-9a-f]{64}"/);
  assert.match(bootstrap, /UV_SHA256="[0-9a-f]{64}"/);
  assert.match(bootstrap, /ZIG_ARCHIVE_SHA256="[0-9a-f]{64}"/);
  assert.match(
    bootstrap,
    /mktemp --suffix=\.tar\.gz "\$RUNNER_ROOT\/\.actions-runner\.XXXXXX"/,
    'install_runner_archive must use GNU-compatible mktemp --suffix=.tar.gz with trailing XXXXXX'
  );
  assert.doesNotMatch(
    bootstrap,
    /mktemp "[^"]*XXXXXX\.[^"]+"/,
    'GNU mktemp templates must end in XXXXXX unless --suffix is passed'
  );
  const uvFn = bootstrap.match(/install_uv_verified\(\) \{[\s\S]*?\n\}/)?.[0] ?? '';
  assert.ok(uvFn, 'install_uv_verified helper must exist');
  assert.match(
    uvFn,
    /fetch_verified[\s\S]*"\$tmp\/\$archive"[\s\S]*"\$UV_SHA256"/,
    'install_uv_verified must verify the downloaded uv archive with UV_SHA256'
  );
  assert.match(
    uvFn,
    /install -m 0755 "\$tmp\/uv-x86_64-unknown-linux-gnu\/uv" "\$HOME\/\.local\/bin\/uv"/,
    'install_uv_verified must install the verified uv binary into $HOME/.local/bin/uv'
  );
  const zigFn = bootstrap.match(/install_zig_verified\(\) \{[\s\S]*?\n\}/)?.[0] ?? '';
  assert.ok(zigFn, 'install_zig_verified helper must exist');
  assert.match(
    zigFn,
    /fetch_verified[\s\S]*"\$tmp\/\$archive"[\s\S]*"\$ZIG_ARCHIVE_SHA256"/,
    'install_zig_verified must verify the downloaded Zig archive with ZIG_ARCHIVE_SHA256'
  );
  assert.match(
    zigFn,
    /tar -xJf "\$tmp\/\$archive" -C "\$tmp"[\s\S]*mv "\$tmp\/zig-x86_64-linux-\$ZIGLANG_VERSION" "\$target_dir"[\s\S]*ln -sfn "\$target_dir\/zig" "\$HOME\/\.local\/bin\/zig"/,
    'install_zig_verified must extract the verified archive, move it to $target_dir, and symlink $target_dir/zig into $HOME/.local/bin/zig'
  );
  assert.doesNotMatch(
    bootstrap,
    /uv"?\s+tool install/,
    'unhashed uv tool install must not be used'
  );
  const publisher = fs.readFileSync('deploy/ci-runners/bootstrap-platform-publisher.sh', 'utf8');
  assert.match(publisher, /NODESOURCE_GPG_SHA256="[0-9a-f]{64}"/);
  assert.match(publisher, /NODESOURCE_GPG_FPR="[0-9A-F]{40}"/);
  assert.match(
    publisher,
    /nodesource_key_tmp="\$\(mktemp\)"\n\s*trap 'rm -f "\$\{nodesource_key_tmp:-\}"' EXIT/,
    'publisher must register a single-quoted EXIT cleanup trap right after creating nodesource_key_tmp'
  );
  assert.doesNotMatch(
    publisher,
    /actions-runner-linux-x64-\*\.tar\.gz/,
    'publisher must unpack the exact versioned runner tarball, not a glob'
  );
  assert.match(publisher, /tarball="\$root\/actions-runner-linux-x64-\$6\.tar\.gz"/);
  assert.match(publisher, /printf "%s  %s\\n" "\$7" "\$tarball" \| sha256sum --check --status/);
  assert.ok(publisher.includes('LABELS="${LABELS:-artifact-builder,release-publisher}"'));
  assert.match(publisher, /ORG_URL="https:\/\/github\.com\/GroepOnline"/);
  assert.ok(publisher.includes('RUNNER_GROUP="${RUNNER_GROUP:-commander-release-publisher}"'));
  assert.match(publisher, /--url "\$2" --runnergroup "\$4" --name "\$3" --labels "\$5"/);
  assert.doesNotMatch(
    publisher,
    /--token\b|\$\{1:-/,
    'the registration token must never ride child-process argv (/proc/*/cmdline)'
  );
  assert.match(
    publisher,
    /IFS= read -r ACTIONS_RUNNER_INPUT_TOKEN/,
    'runner v2.337 consumes the token from stdin via ACTIONS_RUNNER_INPUT_TOKEN'
  );
  assert.match(
    publisher,
    /printf '%s\\n' "\$RUNNER_TOKEN" \| runuser/,
    'the token enters the publisher user only through the runuser stdin pipe'
  );
  assert.doesNotMatch(publisher, /REPO_URL=/);
  assert.match(publisher, /service_name="\$\(cat "\$dir\/\.service"\)"/);
  assert.match(publisher, /bootstrap-runner-toolchain\.sh runner/);
  assert.doesNotMatch(publisher, /bootstrap-runner-toolchain\.sh tools/);
  assert.match(
    publisher,
    /command -v docker >\/dev\/null \|\| need\+=\(docker\.io\)/,
    'an existing Docker installation must not be replaced by docker.io'
  );
  assert.doesNotMatch(
    publisher,
    /usermod -aG (sudo|lxd|adm)/,
    'the trusted publisher user never gets sudo-class groups'
  );
  const provision = fs.readFileSync('deploy/ci-runners/provision-platform-publisher.sh', 'utf8');
  assert.match(
    provision,
    /--protected-parameters "RUNNER_TOKEN=/,
    'the registration token only travels as a protected parameter'
  );
  assert.ok(
    provision.includes('SUBSCRIPTION="${SUBSCRIPTION:-0592e371-dd2b-4b0c-a0b6-4eaa6004267c}"')
  );
  assert.ok(provision.includes('RG="${RG:-rg-chefgroep-release-sec}"'));
  assert.ok(provision.includes('VM="${VM:-chef-release-sec-01}"'));
  assert.ok(provision.includes('GH_BIN="${GH_BIN:-gh}"'));
  assert.ok(
    provision.includes('"$GH_BIN" api -X POST "orgs/$ORG/actions/runners/registration-token"')
  );
  assert.doesNotMatch(provision, /chef-gh|repos\/\$REPO\/actions\/runners\/registration-token/);
  assert.match(provision, /actions\/runner-groups\/\$group_id\/repositories/);
  assert.match(provision, /--parameters "RUNNER_GROUP=\$RUNNER_GROUP"/);
  assert.equal(
    provision.split('--subscription "$SUBSCRIPTION"').length - 1,
    2,
    'both managed run-command calls are pinned to the selected Azure subscription'
  );
});

test('publisher provisioning converges on the single live publisher identity and fails closed', () => {
  const bootstrap = fs.readFileSync('deploy/ci-runners/bootstrap-platform-publisher.sh', 'utf8');
  const provision = fs.readFileSync('deploy/ci-runners/provision-platform-publisher.sh', 'utf8');

  assert.ok(bootstrap.includes('SLOT="${SLOT:-chef-release-sec-01}"'));
  assert.ok(bootstrap.includes('LABELS="${LABELS:-artifact-builder,release-publisher}"'));
  assert.match(bootstrap, /\.agentName \/\/ empty/);
  assert.match(bootstrap, /existing runner identity mismatch/);

  assert.ok(provision.includes('SLOT="${SLOT:-chef-release-sec-01}"'));
  assert.ok(provision.includes('REQUIRED_LABELS=(artifact-builder release-publisher)'));
  assert.match(
    provision,
    /--parameters "RUNNER_GROUP=\$RUNNER_GROUP" "SLOT=\$SLOT" "LABELS=\$LABELS"/
  );
  assert.match(provision, /publisher already healthy; provisioning skipped/);
  assert.match(
    provision,
    /existing runner group state is unhealthy; refusing automatic reprovision/
  );
  assert.match(provision, /runner group must contain exactly one runner/);
  assert.match(provision, /runner is not online/);
  assert.match(provision, /runner is missing required label/);
  assert.doesNotMatch(provision, /select\(\.name=="platform-commander-publisher"\)/);
});
