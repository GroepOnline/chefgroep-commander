import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildTest } from '../helpers.mjs';
import { writeInstallerArtifact } from './fixtures/installer-artifact.mjs';
import { run, root, target, installerArtifact } from './native-artifact-helpers.mjs';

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
    let built = writeInstallerArtifact({
      root,
      sha,
      dir: glibcOut,
      nativeTarget,
      manifest: { linux_glibc_required: '99.99' },
    });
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

    built = writeInstallerArtifact({
      root,
      sha,
      dir: loaderOut,
      nativeTarget,
      binaryBody: '#!/bin/sh\necho loader-failed >&2\nexit 1\n',
    });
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
    let info = writeInstallerArtifact({ root, sha, dir: source });
    let result = run(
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
    info = writeInstallerArtifact({ root, sha, dir: wrong, nativeTarget: wrongTarget });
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
      const source = writeInstallerArtifact({ root, sha, dir: sourceOut });
      let result = run(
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

    const source = writeInstallerArtifact({ root, sha, dir: sourceOut });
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

      const source = writeInstallerArtifact({ root, sha: sourceSha, dir: sourceOut });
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
