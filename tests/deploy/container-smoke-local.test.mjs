import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../deploy/container/smoke-local.sh', import.meta.url));
const image = 'ghcr.io/groeponline/chefgroep-commander@sha256:' + 'a'.repeat(64);

function fixture(t, env = {}) {
  const root = mkdtempSync(join(tmpdir(), 'commander-container-smoke-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const engine = '#!/bin/sh\nif [ "$1" = context ]; then echo unix:///local/docker.sock; exit 0; fi\nprintf "%s\\n" "$@"\n';
  for (const name of ['docker', 'podman']) {
    writeFileSync(join(root, name), engine, { mode: 0o700 });
  }
  return { PATH: root + ':/usr/bin:/bin', ...env };
}

test('runs only the baked smoke in an isolated local Docker container', (t) => {
  const args = execFileSync('bash', [script, image], { env: fixture(t), encoding: 'utf8' })
    .trimEnd().split('\n');
  assert.deepEqual(args, [
    '--host', 'unix:///local/docker.sock', 'run', '--rm', '--pull=never',
    '--network=none', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges',
    '--pids-limit=128', '--user=node', '--workdir=/opt/commander',
    '--tmpfs', '/tmp:rw,nosuid,nodev,mode=1777,size=64m',
    '--entrypoint=node', image, 'scripts/ci/native-gateway-smoke.mjs', './bin/commanderd',
  ]);
});

test('supports local Podman but not mutable tags, external engines or arbitrary images', (t) => {
  const env = fixture(t, { COMMANDER_CONTAINER_ENGINE: 'podman', CONTAINER_HOST: 'ssh://remote' });
  assert.match(execFileSync('bash', [script, image], { env, encoding: 'utf8' }), /^--remote=false\nrun\n/);
  for (const invalid of ['ghcr.io/groeponline/chefgroep-commander:latest', image.replace('groeponline', 'example'), '--privileged']) {
    assert.equal(spawnSync('bash', [script, invalid], { env }).status, 2);
  }
  assert.equal(spawnSync('bash', [script, image], {
    env: { ...env, COMMANDER_CONTAINER_ENGINE: 'docker', DOCKER_HOST: 'tcp://remote:2375' },
  }).status, 2);
});
