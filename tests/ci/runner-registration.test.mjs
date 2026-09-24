import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../deploy/ci-runners/register-az-spot-commander-runners.sh', import.meta.url));
function mockSudo(dir) {
  // Services refuse direct invocation, just like GitHub's root-only svc.sh.
  fs.writeFileSync(path.join(dir, 'sudo'), '#!/bin/sh\n[ "$1" = -n ] || exit 90\nshift\nexport MOCK_ROOT=1\nexec "$@"\n', { mode: 0o700 });
}
function run(slot) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-runner-mock-'));
  const argsFile = path.join(dir, 'ssh-args');
  const stdinFile = path.join(dir, 'ssh-stdin');
  const ghAudit = path.join(dir, 'gh-audit');
  const token = 'ghs_fake_test_only';
  fs.writeFileSync(path.join(dir, 'gh'), '#!/bin/sh\necho called > "$GH_AUDIT"\nprintf "%s\\n" ghs_fake_test_only\n', { mode: 0o700 });
  fs.writeFileSync(path.join(dir, 'ssh'), '#!/bin/sh\nprintf "%s\\n" "$*" > "$SSH_ARGS_FILE"\ncat > "$SSH_STDIN_FILE"\n', { mode: 0o700 });
  const result = spawnSync('bash', [script, slot], {
    encoding: 'utf8', timeout: 5000,
    env: { PATH: `${dir}:/usr/bin:/bin`, HOME: dir,
      SSH_ARGS_FILE: argsFile, SSH_STDIN_FILE: stdinFile, GH_AUDIT: ghAudit },
  });
  return { dir, result, argsFile, stdinFile, ghAudit, token };
}

test('registration token is streamed over stdin and absent from SSH arguments', () => {
  const r = run('az-spot-commander-ci');
  try {
    assert.equal(r.result.status, 0, r.result.stderr);
    const args = fs.readFileSync(r.argsFile, 'utf8');
    const streamed = fs.readFileSync(r.stdinFile, 'utf8');
    assert.doesNotMatch(args, /ghs_fake_test_only/);
    assert.doesNotMatch(r.result.stdout + r.result.stderr, /ghs_fake_test_only/);
    assert.match(args, /bash -s -- register 'az-spot-commander-ci'/);
    assert.ok(streamed.startsWith(`export RUNNER_TOKEN=${r.token}\n`));
    assert.match(streamed, /set -euo pipefail/);
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

test('invalid runner slot is rejected before minting any credential', () => {
  const r = run('az-spot-commander-ci;touch /tmp/forbidden');
  try {
    assert.equal(r.result.status, 2);
    assert.match(r.result.stderr, /unknown runner slot/);
    assert.equal(fs.existsSync(r.ghAudit), false);
    assert.equal(fs.existsSync(r.stdinFile), false);
  } finally {
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

test('register_slot resolves its target dir with nounset and an existing slot', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-runner-slot-'));
  try {
    const slot = 'az-spot-commander-ci';
    const root = path.join(dir, 'actions-runners');
    const slotDir = path.join(root, slot);
    fs.mkdirSync(slotDir, { recursive: true });
    fs.writeFileSync(path.join(slotDir, '.runner'), '{}');
    fs.writeFileSync(path.join(slotDir, 'svc.sh'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    mockSudo(dir);
    fs.writeFileSync(path.join(dir, 'systemctl'), '#!/bin/sh\necho active\n', { mode: 0o700 });
    const bootstrap = fileURLToPath(new URL('../../deploy/ci-runners/bootstrap-az-spot-runner.sh', import.meta.url));
    const source = fs.readFileSync(bootstrap, 'utf8');
    const start = source.indexOf('register_slot() {');
    const end = source.indexOf('\ncase "${1:-}" in', start);
    assert.ok(start >= 0 && end > start);
    const fn = source.slice(start, end);
    const scriptText = `set -euo pipefail\nRUNNER_ROOT="$1"\nRUNNER_TOKEN=ghs_fake\nslot_labels() { echo pr-isolated; }\n${fn}\nregister_slot ${slot}\n`;
    const result = spawnSync('bash', ['-c', scriptText, 'mock', root], {
      encoding: 'utf8', timeout: 5000, env: { PATH: `${dir}:/usr/bin:/bin`, HOME: dir },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /active/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('registration hardens an existing runner directory and credentials', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-runner-permissions-'));
  try {
    const root = path.join(dir, 'actions-runners');
    const slotDir = path.join(root, 'az-spot-commander-ci');
    fs.mkdirSync(slotDir, { recursive: true, mode: 0o755 });
    fs.chmodSync(slotDir, 0o755);
    fs.writeFileSync(path.join(slotDir, '.runner'), '{}');
    fs.writeFileSync(path.join(slotDir, '.credentials'), 'fake-test-value', { mode: 0o664 });
    fs.chmodSync(path.join(slotDir, '.credentials'), 0o664);
    fs.writeFileSync(path.join(slotDir, 'svc.sh'), '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    mockSudo(dir);
    fs.writeFileSync(path.join(dir, 'systemctl'), '#!/bin/sh\necho active\n', { mode: 0o700 });
    const bootstrap = fileURLToPath(new URL('../../deploy/ci-runners/bootstrap-az-spot-runner.sh', import.meta.url));
    const source = fs.readFileSync(bootstrap, 'utf8');
    const fn = source.slice(source.indexOf('register_slot() {'), source.indexOf('\ncase "${1:-}" in'));
    const scriptText = `set -euo pipefail\nRUNNER_ROOT="$1"\nRUNNER_TOKEN=ghs_fake\nslot_labels() { echo pr-isolated; }\n${fn}\nregister_slot az-spot-commander-ci\n`;
    const result = spawnSync('bash', ['-c', scriptText, 'mock', root], {
      encoding: 'utf8', timeout: 5000, env: { PATH: `${dir}:/usr/bin:/bin`, HOME: dir },
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.statSync(slotDir).mode & 0o777, 0o700);
    assert.equal(fs.statSync(path.join(slotDir, '.credentials')).mode & 0o777, 0o600);
    const external = path.join(dir, 'external-credential');
    fs.writeFileSync(external, 'never-chmod', { mode: 0o664 });
    fs.chmodSync(external, 0o664);
    fs.rmSync(path.join(slotDir, '.credentials'));
    fs.symlinkSync(external, path.join(slotDir, '.credentials'));
    const unsafe = spawnSync('bash', ['-c', scriptText, 'mock', root], {
      encoding: 'utf8', timeout: 5000, env: { PATH: `${dir}:/usr/bin:/bin`, HOME: dir },
    });
    assert.notEqual(unsafe.status, 0);
    assert.match(unsafe.stderr, /symlinked runner credential refused/);
    assert.equal(fs.statSync(external).mode & 0o777, 0o664);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('registered runner recovers a missing system service and fails if service startup fails', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-runner-service-'));
  try {
    const slot = 'az-spot-commander-ci';
    const slotDir = path.join(dir, 'actions-runners', slot);
    const calls = path.join(dir, 'service-calls');
    fs.mkdirSync(slotDir, { recursive: true });
    fs.writeFileSync(path.join(slotDir, '.runner'), '{}');
    fs.writeFileSync(path.join(slotDir, 'svc.sh'), `#!/bin/sh
[ "$MOCK_ROOT" = 1 ] || { echo 'Must run as sudo' >&2; exit 1; }
printf '%s\\n' "$*" >> "$SERVICE_CALLS"
case "$1" in
  install) [ "$2" = "$(id -un)" ] || exit 2; touch "$(dirname "$0")/.service" ;;
  start) [ "$FAIL_START" != 1 ] || exit 7 ;;
esac
`, { mode: 0o700 });
    mockSudo(dir);
    fs.writeFileSync(path.join(dir, 'systemctl'), '#!/bin/sh\necho active\n', { mode: 0o700 });
    const bootstrap = fileURLToPath(new URL('../../deploy/ci-runners/bootstrap-az-spot-runner.sh', import.meta.url));
    const env = { PATH: `${dir}:/usr/bin:/bin`, HOME: dir, RUNNER_TOKEN: 'ghs_fake', SERVICE_CALLS: calls };
    const invoke = (extra = {}) => spawnSync('bash', [bootstrap, 'register', slot], {
      encoding: 'utf8', timeout: 5000, env: { ...env, ...extra },
    });
    const first = invoke();
    assert.equal(first.status, 0, first.stderr);
    const user = spawnSync('id', ['-un'], { encoding: 'utf8' }).stdout.trim();
    assert.equal(fs.readFileSync(calls, 'utf8'), `install ${user}\nstart\n`);
    assert.equal(invoke().status, 0);
    assert.equal(fs.readFileSync(calls, 'utf8'), `install ${user}\nstart\nstart\n`);
    const failed = invoke({ FAIL_START: '1' });
    assert.equal(failed.status, 7);
    assert.doesNotMatch(failed.stdout, /active/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('register refuses to extract before a verified runner tarball exists', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-runner-tarball-'));
  try {
    const bootstrap = fileURLToPath(new URL('../../deploy/ci-runners/bootstrap-az-spot-runner.sh', import.meta.url));
    const result = spawnSync('bash', [bootstrap, 'register', 'az-spot-commander-ci'], {
      encoding: 'utf8',
      timeout: 5000,
      env: { PATH: '/usr/bin:/bin', HOME: dir, RUNNER_TOKEN: 'ghs_fake' },
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /runner tarball missing or failed digest check/);
    assert.equal(fs.existsSync(path.join(dir, 'actions-runners', 'az-spot-commander-ci', 'config.sh')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('system package install is noninteractive and node older than 22 stops first', () => {
  const bootstrap = fileURLToPath(new URL('../../deploy/ci-runners/bootstrap-az-spot-runner.sh', import.meta.url));
  const source = fs.readFileSync(bootstrap, 'utf8');
  const start = source.indexOf('install_system_deps() {');
  const end = source.indexOf('\ninstall_tools() {', start);
  assert.ok(start >= 0 && end > start);
  const fn = source.slice(start, end);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-runner-deps-'));
  try {
    const sudoLog = path.join(dir, 'sudo-log');
    fs.writeFileSync(path.join(dir, 'node'), '#!/bin/sh\nif [ "$1" = "-p" ]; then printf "%s\\n" "$FAKE_NODE_MAJOR"; exit 0; fi\nexit 1\n', { mode: 0o700 });
    fs.writeFileSync(path.join(dir, 'sudo'), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$SUDO_LOG"\nexit 0\n', { mode: 0o700 });
    const scriptText = `set -euo pipefail\n${fn}\ninstall_system_deps\n`;
    const bash = '/bin/bash';
    const old = spawnSync(bash, ['-c', scriptText], {
      encoding: 'utf8',
      timeout: 5000,
      env: { PATH: `${dir}:/usr/bin:/bin`, HOME: dir, FAKE_NODE_MAJOR: '20', SUDO_LOG: sudoLog },
    });
    assert.notEqual(old.status, 0);
    assert.match(old.stderr, /system node < 22/);
    assert.equal(fs.existsSync(sudoLog), false);
    const current = spawnSync(bash, ['-c', scriptText], {
      encoding: 'utf8',
      timeout: 5000,
      env: { PATH: dir, HOME: dir, FAKE_NODE_MAJOR: '22', SUDO_LOG: sudoLog },
    });
    assert.equal(current.status, 0, current.stderr);
    const sudoArgs = fs.readFileSync(sudoLog, 'utf8');
    assert.match(sudoArgs, /^-n apt-get update -y$/m);
    assert.match(sudoArgs, /^-n apt-get install -y /m);
    assert.doesNotMatch(sudoArgs, /^apt-get /m);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
