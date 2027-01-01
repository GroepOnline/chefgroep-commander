import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const script = path.join(root, 'scripts/publish-release-images.sh');
const sha = 'a'.repeat(40);
function fixture(t, mode = 'absent', hostArch = 'x86_64', capacity = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-image-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dist = path.join(dir, 'dist');
  const bin = path.join(dir, 'bin');
  const dockerRoot = path.join(dir, 'docker-root');
  fs.mkdirSync(dist);
  fs.mkdirSync(bin);
  fs.mkdirSync(dockerRoot);
  for (const target of ['x86_64-unknown-linux-gnu', 'aarch64-unknown-linux-gnu']) {
    const name = `chefgroep-commander-fixture-${target}.tar.gz`;
    const data = Buffer.from(target);
    fs.writeFileSync(path.join(dist, name), data);
    fs.writeFileSync(
      path.join(dist, `${name}.sha256`),
      `${crypto.createHash('sha256').update(data).digest('hex')}  ${name}\n`
    );
  }
  const log = path.join(dir, 'docker.log');
  const dfLog = path.join(dir, 'df.log');
  fs.writeFileSync(path.join(bin, 'uname'), '#!/bin/sh\nprintf "%s\\n" "$IMAGE_TEST_HOST_ARCH"\n', {
    mode: 0o755,
  });
  fs.writeFileSync(
    path.join(bin, 'df'),
    `#!${process.execPath}
const fs = require('node:fs'), e = process.env, args = process.argv.slice(2);
const calls = fs.existsSync(e.IMAGE_TEST_LOG) ? fs.readFileSync(e.IMAGE_TEST_LOG, 'utf8').trim().split('\\n').map(JSON.parse) : [];
const stage = calls.filter(a => a[0] === 'buildx' && a[1] === 'build').length;
const place = args.at(-1) === e.IMAGE_TEST_DIST ? 'dist' : args.at(-1) === e.IMAGE_TEST_DOCKER_ROOT ? 'docker' : 'context';
const writes = calls.filter(a => a[0] === 'push' || (a[0] === 'manifest' && ['create', 'push'].includes(a[1]))).length;
fs.appendFileSync(e.IMAGE_TEST_DF_LOG, JSON.stringify({ stage, place, args, writes, archivePresent: place === 'context' && fs.existsSync(require('node:path').join(args.at(-1), 'runtime.tar.gz')) }) + '\\n');
const observation = JSON.parse(e.IMAGE_TEST_CAPACITY)[stage]?.[place] ?? {};
console.log('Filesystem 1024-blocks Used Available Capacity Mounted on\\nfixture 20000000 1000000 ' + (observation.free ?? '10000000') + ' 5% /');
if (observation.fail) process.exit(94);
`,
    { mode: 0o755 }
  );
  fs.writeFileSync(
    path.join(bin, 'docker'),
    `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.IMAGE_TEST_LOG, JSON.stringify(args) + '\\n');
if (args[0] === 'info') {
  if (process.env.IMAGE_TEST_MODE === 'docker-root-fails') process.exit(95);
  console.log(process.env.IMAGE_TEST_MODE === 'docker-root-relative' ? 'relative' : process.env.IMAGE_TEST_MODE === 'docker-root-missing' ? process.env.IMAGE_TEST_DOCKER_ROOT + '/missing' : process.env.IMAGE_TEST_DOCKER_ROOT);
  process.exit(0);
}
if (args[0] === 'manifest' && args[1] === 'inspect') {
  if (args[2]?.includes('@sha256:')) {
    if (process.env.IMAGE_TEST_MODE === 'manifest-index') console.log(JSON.stringify({ schemaVersion: 2, manifests: [{ digest: 'sha256:' + 'b'.repeat(64) }] }));
    else console.log(JSON.stringify({ schemaVersion: 2, config: { digest: 'sha256:' + 'b'.repeat(64) }, layers: [] }));
    process.exit(0);
  }
  if (process.env.IMAGE_TEST_MODE === 'exists') { console.log('{}'); process.exit(0); }
  console.error(process.env.IMAGE_TEST_MODE === 'denied' ? 'unauthorized' : 'manifest unknown'); process.exit(1);
}
if (args[0] === 'image' && args[1] === 'inspect') console.log('ghcr.io/fixture/commander@sha256:' + 'b'.repeat(64));
if (args[0] === 'manifest' && args[1] === 'push') console.log('sha256:' + 'c'.repeat(64));
if (process.env.IMAGE_TEST_MODE === 'arm64-fails' && args[0] === 'run' && args.includes('--platform=linux/arm64')) process.exit(1);
`,
    { mode: 0o755 }
  );
  return {
    dist,
    log,
    dfLog,
    dockerRoot,
    run: () =>
      spawnSync('bash', [script, 'v0.2.5', sha, dist, 'ghcr.io/fixture/commander'], {
        cwd: root,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${bin}:${process.env.PATH}`,
          GITHUB_REPOSITORY: 'fixture/commander',
          GITHUB_ENV: path.join(dir, 'github-env'),
          IMAGE_TEST_MODE: mode,
          IMAGE_TEST_LOG: log,
          IMAGE_TEST_HOST_ARCH: hostArch,
          IMAGE_TEST_DIST: dist,
          IMAGE_TEST_DOCKER_ROOT: dockerRoot,
          IMAGE_TEST_DF_LOG: dfLog,
          IMAGE_TEST_CAPACITY: JSON.stringify(capacity),
        },
      }),
  };
}

test('image publication contract uses both verified tarballs and immutable platform digests', (t) => {
  const f = fixture(t);
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  const calls = fs.readFileSync(f.log, 'utf8').trim().split('\n').map(JSON.parse);
  const builds = calls.filter((args) => args[0] === 'buildx' && args[1] === 'build');
  assert.equal(builds.length, 2);
  for (const arch of ['amd64', 'arm64']) {
    const build = builds.find((args) => args.includes('--platform=linux/' + arch));
    assert.ok(build, 'missing build for ' + arch);
    assert.ok(build.includes('--provenance=false'), 'prevent BuildKit attestation indexes');
    assert.ok(
      build.includes('--load'),
      'load single-platform Docker images before local runtime probe'
    );
  }
  const pushedManifests = calls.filter(
    (args) => args[0] === 'manifest' && args[1] === 'inspect' && args[2].includes('@sha256:')
  );
  assert.equal(pushedManifests.length, 2);
  assert.equal(calls.filter((args) => args[0] === 'run').length, 4);
  const firstPush = calls.findIndex((args) => args[0] === 'push');
  assert.equal(calls.slice(0, firstPush).filter((args) => args[0] === 'run').length, 4);
  for (const [arch, target] of [
    ['amd64', 'x86_64-unknown-linux-gnu'],
    ['arm64', 'aarch64-unknown-linux-gnu'],
  ]) {
    const probes = calls.filter(
      (args) => args[0] === 'run' && args.includes(`--platform=linux/${arch}`)
    );
    assert.equal(probes.length, 2);
    assert.ok(probes.some((args) => args.at(-1) === target));
  }
  const manifest = calls.find((args) => args[0] === 'manifest' && args[1] === 'create');
  assert.ok(manifest.slice(3).every((ref) => /@sha256:[0-9a-f]{64}$/.test(ref)));
  const receipt = JSON.parse(fs.readFileSync(path.join(f.dist, 'release-image.json')));
  assert.equal(receipt.source_sha, sha);
  assert.equal(receipt.native_artifacts_reused, true);
  assert.equal(receipt.arm64_image_runtime_probe, true);
  assert.equal(receipt.publisher_arch, 'amd64');
  assert.equal(receipt.amd64_runtime_probe_emulated, false);
  assert.equal(receipt.arm64_runtime_probe_emulated, true);
});

test('image publication checks all three filesystems at exact build and push thresholds', (t) => {
  const capacity = Object.fromEntries(
    [0, 1, 2].map((stage) => [
      stage,
      Object.fromEntries(
        ['dist', 'context', 'docker'].map((place) => [
          place,
          { free: stage === 2 ? '1048576' : '4194304' },
        ])
      ),
    ])
  );
  const f = fixture(t, 'absent', 'x86_64', capacity);
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  const observations = fs.readFileSync(f.dfLog, 'utf8').trim().split('\n').map(JSON.parse);
  assert.equal(observations.length, 9);
  for (const stage of [0, 1, 2]) {
    const current = observations.filter((item) => item.stage === stage);
    assert.deepEqual(current.map((item) => item.place).sort(), ['context', 'dist', 'docker']);
    assert.ok(current.every((item) => item.writes === 0));
    assert.ok(
      current.every((item) => !item.archivePresent),
      'staged archive must be reclaimed after each successful image build'
    );
    assert.ok(current.every((item) => item.args[0] === '-Pk' && item.args[1] === '--'));
  }
  const calls = fs.readFileSync(f.log, 'utf8').trim().split('\n').map(JSON.parse);
  assert.deepEqual(
    calls.filter((args) => args[0] === 'info'),
    [['info', '--format', '{{.DockerRootDir}}']]
  );
  assert.equal(calls.filter((args) => args[0] === 'push').length, 2);
});

for (const [name, stage, free, expectedBuilds, expectedProbes] of [
  ['insufficient capacity before the first image', 0, '4194303', 0, 0],
  ['measured exhaustion after the first image', 1, '1640000', 1, 2],
  ['insufficient reserve after both probes', 2, '1048575', 2, 4],
]) {
  for (const place of ['dist', 'context', 'docker']) {
    test(`${name} on ${place} prevents further builds and every registry write`, (t) => {
      const f = fixture(t, 'absent', 'x86_64', { [stage]: { [place]: { free } } });
      const result = f.run();
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /image publication capacity.*less than/);
      const calls = fs.readFileSync(f.log, 'utf8').trim().split('\n').map(JSON.parse);
      assert.equal(
        calls.filter((args) => args[0] === 'buildx' && args[1] === 'build').length,
        expectedBuilds
      );
      assert.equal(calls.filter((args) => args[0] === 'run').length, expectedProbes);
      assert.ok(
        calls.every(
          (args) =>
            args[0] !== 'push' && !(args[0] === 'manifest' && ['create', 'push'].includes(args[1]))
        )
      );
      assert.equal(fs.existsSync(path.join(f.dist, 'release-image.json')), false);
    });
  }
}

test('image publication fails closed on unreadable and malformed free-space data', (t) => {
  for (const place of ['dist', 'context', 'docker']) {
    for (const observation of [
      { free: '10000000', fail: true },
      { free: '' },
      { free: 'unknown' },
      { free: '-1' },
      { free: '4194304.0' },
      { free: '08' },
      { free: '999999999999999999999999' },
    ]) {
      const f = fixture(t, 'absent', 'x86_64', { 0: { [place]: observation } });
      const result = f.run();
      assert.equal(result.status, 1, `${place}: ${JSON.stringify(observation)}`);
      assert.match(result.stderr, observation.fail ? /df failed/ : /free space unreadable/);
      const calls = fs.readFileSync(f.log, 'utf8').trim().split('\n').map(JSON.parse);
      assert.ok(
        calls.every(
          (args) =>
            ['info', 'manifest'].includes(args[0]) && args[1] !== 'create' && args[1] !== 'push'
        )
      );
    }
  }
});

for (const mode of ['docker-root-fails', 'docker-root-relative', 'docker-root-missing']) {
  test(`image publication refuses ${mode} before building or pushing`, (t) => {
    const f = fixture(t, mode);
    const result = f.run();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Docker root/);
    const calls = fs.readFileSync(f.log, 'utf8').trim().split('\n').map(JSON.parse);
    assert.ok(
      calls.every(
        (args) =>
          ['info', 'manifest'].includes(args[0]) && args[1] !== 'create' && args[1] !== 'push'
      )
    );
    assert.equal(fs.existsSync(f.dfLog), false);
  });
}

test('nested attestation index is refused before a combined registry manifest is published', (t) => {
  const f = fixture(t, 'manifest-index');
  const result = f.run();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /single-platform image manifest, not a manifest list/);
  const calls = fs.readFileSync(f.log, 'utf8').trim().split('\n').map(JSON.parse);
  assert.ok(
    calls.some(
      (args) => args[0] === 'manifest' && args[1] === 'inspect' && args[2].includes('@sha256:')
    )
  );
  assert.ok(
    calls.every((args) => !(args[0] === 'manifest' && ['create', 'push'].includes(args[1])))
  );
});

test('ARM publisher records native ARM and emulated AMD probes separately', (t) => {
  const f = fixture(t, 'absent', 'aarch64');
  const result = f.run();
  assert.equal(result.status, 0, result.stderr);
  const receipt = JSON.parse(fs.readFileSync(path.join(f.dist, 'release-image.json')));
  assert.equal(receipt.publisher_arch, 'arm64');
  assert.equal(receipt.amd64_runtime_probe_emulated, true);
  assert.equal(receipt.arm64_runtime_probe_emulated, false);
});

test('the actual image identity probe accepts native CLI usage and rejects broken execution', (t) => {
  const f = fixture(t);
  assert.equal(f.run().status, 0);
  const calls = fs.readFileSync(f.log, 'utf8').trim().split('\n').map(JSON.parse);
  const args = calls.find((call) => call[0] === 'run' && call.includes('-e'));
  const image = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-native-probe-'));
  t.after(() => fs.rmSync(image, { recursive: true, force: true }));
  fs.mkdirSync(path.join(image, 'bin'));
  fs.writeFileSync(path.join(image, 'package.json'), '{"version":"0.2.5"}');
  for (const [body, accepted] of [
    ['echo "commanderd: usage: commanderd" >&2; exit 2', true],
    ['echo "commanderd: usage: commanderd" >&2; exit 0', false],
    ['echo "loader unavailable" >&2; exit 2', false],
    ['kill -TERM $$', false],
  ]) {
    const binary = `#!/bin/sh\n${body}\n`;
    fs.writeFileSync(path.join(image, 'bin/commanderd'), binary, { mode: 0o755 });
    fs.writeFileSync(
      path.join(image, 'release-manifest.json'),
      JSON.stringify({
        git_sha: sha,
        version: '0.2.5',
        native_target: 'x86_64-unknown-linux-gnu',
        commanderd_path: 'bin/commanderd',
        commanderd_sha256: crypto.createHash('sha256').update(binary).digest('hex'),
      })
    );
    const result = spawnSync(process.execPath, args.slice(args.indexOf('-e')), {
      cwd: image,
      encoding: 'utf8',
      timeout: 5000,
    });
    assert.equal(result.status === 0, accepted, `${body}\n${result.stderr}`);
  }
});

test('a failed second architecture probe prevents every registry write', (t) => {
  const f = fixture(t, 'arm64-fails');
  assert.notEqual(f.run().status, 0);
  const calls = fs.readFileSync(f.log, 'utf8').trim().split('\n').map(JSON.parse);
  assert.ok(
    calls.every(
      (args) =>
        args[0] !== 'push' && !(args[0] === 'manifest' && ['create', 'push'].includes(args[1]))
    )
  );
});

test('unsupported publisher architecture fails before registry access', (t) => {
  const f = fixture(t, 'absent', 'riscv64');
  assert.notEqual(f.run().status, 0);
  assert.equal(fs.existsSync(f.log), false);
});

for (const mode of ['exists', 'denied']) {
  test(`image publisher refuses ${mode} registry state before any build or push`, (t) => {
    const f = fixture(t, mode);
    const result = f.run();
    assert.notEqual(result.status, 0);
    const calls = fs.readFileSync(f.log, 'utf8').trim().split('\n').map(JSON.parse);
    assert.ok(calls.every((args) => args[0] === 'manifest' && args[1] === 'inspect'));
  });
}

test('image publisher rejects artifact checksum drift', (t) => {
  const f = fixture(t);
  fs.appendFileSync(
    path.join(f.dist, 'chefgroep-commander-fixture-x86_64-unknown-linux-gnu.tar.gz'),
    'drift'
  );
  assert.notEqual(f.run().status, 0);
  assert.equal(fs.existsSync(f.log), false);
});

test('image publisher refuses a partial native target set before registry access', (t) => {
  const f = fixture(t);
  fs.unlinkSync(path.join(f.dist, 'chefgroep-commander-fixture-aarch64-unknown-linux-gnu.tar.gz'));
  const result = f.run();
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /expected one verified runtime/);
  assert.equal(fs.existsSync(f.log), false);
});

test('container only consumes the immutable runtime and defaults to an unprivileged loopback gateway', () => {
  const dockerfile = fs.readFileSync(path.join(root, 'deploy/container/Dockerfile'), 'utf8');
  assert.match(dockerfile, /^FROM node:[^\n]+@sha256:[0-9a-f]{64}$/m);
  assert.match(dockerfile, /^ADD --chown=node:node runtime\.tar\.gz \.\/$/m);
  assert.match(dockerfile, /^USER node$/m);
  assert.doesNotMatch(dockerfile, /^(?:RUN |.*COMMANDER_HOST=0\.0\.0\.0|.*latest)/m);
});
