import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const root = process.cwd();

function run(command, args, env = {}, timeout = 120_000) {
  // Kill the whole command group, including a reader blocked on a malicious FIFO.
  return spawnSync('timeout', ['--signal=KILL', `${timeout / 1000}s`, command, ...args], {
    cwd: root,
    encoding: 'utf8',
    timeout: timeout + 5_000,
    env: { ...process.env, ...env },
  });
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
    descriptor = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    const stat = fs.fstatSync(descriptor);
    assert.equal(stat.isFile(), true);
    return { text: fs.readFileSync(descriptor, 'utf8'), mode: stat.mode & 0o777 };
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
  }
}

function buildNative(sha, dir, target) {
  // Keep this installer regression independent of npm and the production dependency tree.
  // Packaging itself is covered by the release-artifact tests.
  const stage = path.join(dir, 'fixture');
  fs.mkdirSync(path.join(stage, 'bin'), { recursive: true });
  fs.mkdirSync(path.join(stage, 'deploy', 'linux'), { recursive: true });
  const binary = path.join(stage, 'bin', 'commanderd');
  fs.writeFileSync(binary, '#!/bin/sh\necho "usage: commanderd <command>" >&2\nexit 2\n', {
    mode: 0o755,
  });
  const digest = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  fs.writeFileSync(
    path.join(stage, 'release-manifest.json'),
    JSON.stringify({
      schema_version: 2,
      product: 'chefgroep-commander',
      git_sha: sha,
      artifact_format: 'runtime-native-tar-gzip-v2',
      native_target: target,
      commanderd_path: 'bin/commanderd',
      commanderd_sha256: digest(binary),
      linux_glibc_required: '2.17',
      native_build_image: `rust:test@sha256:${'a'.repeat(64)}`,
    })
  );
  for (const name of ['chefgroep-commander.service', 'ensure-runtime-env.mjs']) {
    fs.copyFileSync(path.join(root, 'deploy', 'linux', name), path.join(stage, 'deploy', 'linux', name));
  }
  const files = [
    'bin/commanderd',
    'release-manifest.json',
    'deploy/linux/chefgroep-commander.service',
    'deploy/linux/ensure-runtime-env.mjs',
  ];
  fs.writeFileSync(
    path.join(stage, 'SHA256SUMS'),
    files.map((file) => `${digest(path.join(stage, file))}  ${file}\n`).join('')
  );
  const artifact = path.join(dir, 'native-installer-fixture.tar.gz');
  const result = run('tar', ['-czf', artifact, '-C', stage, '.']);
  assert.equal(result.status, 0, result.stderr);
  return { artifact, hash: digest(artifact) };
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
    result = run('bash', args, env, 10_000);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /digest record.*unsafe|not a regular file/);

    fs.unlinkSync(sidecar);
    const fifo = run('mkfifo', [sidecar]);
    assert.equal(fifo.status, 0, fifo.stderr);
    result = run('bash', args, env, 10_000);
    assert.equal(result.error, undefined, 'pre-existing FIFO must not block the installer');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /digest record.*unsafe|not a regular file/);
    fs.unlinkSync(sidecar);

    // Plant the old predictable staging name with the exact installer PID.
    const victim = path.join(home, 'must-not-change');
    const marker = path.join(home, 'predictable-path');
    fs.writeFileSync(victim, 'untouched\n');
    result = run('bash', [
      '-c',
      'ln -s "$DIGEST_TEST_VICTIM" "$DIGEST_TEST_SIDECAR.tmp.$$"; printf "%s" "$DIGEST_TEST_SIDECAR.tmp.$$" > "$DIGEST_TEST_MARKER"; exec bash "$@"',
      'digest-test',
      ...args,
    ], {
      ...env,
      DIGEST_TEST_VICTIM: victim,
      DIGEST_TEST_SIDECAR: sidecar,
      DIGEST_TEST_MARKER: marker,
    });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(fs.readFileSync(victim, 'utf8'), 'untouched\n');
    const planted = fs.readFileSync(marker, 'utf8');
    assert.equal(fs.lstatSync(planted).isSymbolicLink(), true);
    fs.unlinkSync(planted);
    observedSidecar = readRegularFile(sidecar);
    assert.equal(observedSidecar.text.trim(), built.hash.toLowerCase());

    // Interpose only the final publication call, after the absence check and write.
    // This deterministically exercises the concurrent-winner path without sleeps.
    const hooks = path.join(home, 'hooks');
    fs.mkdirSync(hooks);
    const realLn = run('which', ['ln']).stdout.trim();
    fs.writeFileSync(path.join(hooks, 'ln'), `#!/usr/bin/env bash
set -euo pipefail
destination="\${@: -1}"
if [[ "$destination" == "$DIGEST_TEST_SIDECAR" ]]; then
  printf 'reached\\n' > "$DIGEST_TEST_HOOK_MARKER"
  case "$DIGEST_TEST_WINNER" in
    fifo) mkfifo "$destination";;
    symlink) "${realLn}" -s "$DIGEST_TEST_VICTIM" "$destination";;
    matching) printf '%s\\n' "$DIGEST_TEST_HASH" > "$destination";;
    different) printf '%064d\\n' 0 > "$destination";;
  esac
fi
exec "${realLn}" "$@"
`, { mode: 0o755 });
    for (const winner of ['matching', 'different', 'symlink', 'fifo']) {
      fs.unlinkSync(sidecar);
      fs.rmSync(marker, { force: true });
      // A symlink to the matching digest must still fail closed.
      fs.writeFileSync(victim, `${built.hash.toLowerCase()}\n`);
      result = run('bash', args, {
        ...env,
        PATH: `${hooks}${path.delimiter}${process.env.PATH}`,
        DIGEST_TEST_SIDECAR: sidecar,
        DIGEST_TEST_VICTIM: victim,
        DIGEST_TEST_HASH: built.hash,
        DIGEST_TEST_WINNER: winner,
        DIGEST_TEST_HOOK_MARKER: marker,
      }, 10_000);
      assert.equal(fs.readFileSync(marker, 'utf8'), 'reached\n');
      assert.equal(result.error, undefined, `${winner}: no process timeout`);
      if (winner === 'matching') {
        assert.equal(result.status, 0, result.stderr);
        assert.equal(readRegularFile(sidecar).text, `${built.hash.toLowerCase()}\n`);
      } else {
        assert.notEqual(result.status, 0, winner);
        assert.match(result.stderr, /digest record.*unsafe|not a regular file|concurrent artifact digest record.*differs/);
        if (winner === 'different') assert.equal(readRegularFile(sidecar).text, `${'0'.repeat(64)}\n`);
        if (winner === 'symlink') assert.equal(fs.lstatSync(sidecar).isSymbolicLink(), true);
        if (winner === 'fifo') assert.equal(fs.lstatSync(sidecar).isFIFO(), true);
      }
      assert.equal(fs.readFileSync(victim, 'utf8'), `${built.hash.toLowerCase()}\n`);
      assert.deepEqual(fs.readdirSync(releases).filter((name) => name.includes('.tmp.')), []);
    }
  } finally {
    for (const dir of [out, home]) fs.rmSync(dir, { recursive: true, force: true });
  }
});
