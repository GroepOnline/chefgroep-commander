import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { buildTest } from '../helpers.mjs';
import { writeInstallerArtifact } from './fixtures/installer-artifact.mjs';
import { run, root, target, installerArtifact } from './native-artifact-helpers.mjs';

buildTest('same-SHA native reuse fail-closes when staged commanderd digest diverges', () => {
  const nativeTarget = target();
  if (!nativeTarget) return;
  const sha = run('git', ['rev-parse', 'HEAD']).stdout.trim();
  const firstOut = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-reuse-a-'));
  const secondOut = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-reuse-b-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'cmdr-reuse-home-'));
  const configRoot = path.join(home, '.config');
  try {
    const first = writeInstallerArtifact({
      root,
      sha,
      dir: firstOut,
      nativeTarget,
      binaryBody: '#!/bin/sh\necho \"usage: commanderd fake-a\" >&2\nexit 2\n',
    });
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

    const second = writeInstallerArtifact({
      root,
      sha,
      dir: secondOut,
      nativeTarget,
      binaryBody: '#!/bin/sh\necho \"usage: commanderd fake-b\" >&2\nexit 2\n',
    });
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
      const first = writeInstallerArtifact({
        root,
        sha,
        dir: firstOut,
        nativeTarget,
        manifest: { native_build_image: `rust:first@sha256:${'a'.repeat(64)}` },
      });
      let result = run(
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

      const second = writeInstallerArtifact({
        root,
        sha,
        dir: secondOut,
        nativeTarget,
        manifest: { native_build_image: `rust:second@sha256:${'b'.repeat(64)}` },
      });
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
      const artifact = installerArtifact(sha, out, nativeTarget);
      let result = run(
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
