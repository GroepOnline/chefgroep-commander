import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

const workflow = fs.readFileSync('.github/workflows/release-artifact.yml', 'utf8');

function step(name) {
  const start = workflow.indexOf(`      - name: ${name}\n`);
  assert.notEqual(start, -1, `missing workflow step: ${name}`);
  const next = workflow.indexOf('\n      - ', start + 1);
  return workflow.slice(start, next < 0 ? undefined : next);
}

function shell(name, env) {
  const block = step(name).split('        run: |\n')[1];
  assert.ok(block, `missing shell for ${name}`);
  const script = block
    .split('\n')
    .map((line) => line.replace(/^          /, ''))
    .join('\n');
  return spawnSync('/bin/bash', ['-c', script], {
    env: { PATH: '/usr/bin:/bin', ...env },
    encoding: 'utf8',
    timeout: 5000,
  });
}

test('registry login survives the publishing step for the HOME-based OCI attestation reader', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-registry-auth-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const home = path.join(root, 'runner-home');
  fs.mkdirSync(path.join(home, '.docker'), { recursive: true });
  const existing = path.join(home, '.docker/config.json');
  fs.writeFileSync(existing, 'existing runner configuration');
  const githubEnv = path.join(root, 'github-env');
  const result = shell('Prepare isolated registry authentication', {
    HOME: home,
    RUNNER_TEMP: root,
    GITHUB_ENV: githubEnv,
  });
  assert.equal(result.status, 0, result.stderr);
  const env = Object.fromEntries(
    fs
      .readFileSync(githubEnv, 'utf8')
      .trim()
      .split('\n')
      .map((line) => line.split('='))
  );
  assert.equal(env.DOCKER_CONFIG, path.join(env.RELEASE_REGISTRY_HOME, '.docker'));
  for (const directory of [env.RELEASE_REGISTRY_HOME, env.DOCKER_CONFIG]) {
    assert.equal(fs.statSync(directory).mode & 0o777, 0o700);
  }
  // A completed login step writes only into the workflow's temporary client config.
  const login = spawnSync(
    '/bin/bash',
    [
      '-c',
      'printf \'%s\' \'{"auths":{"ghcr.io":{"auth":"fixture"}}}\' > "$DOCKER_CONFIG/config.json"',
    ],
    {
      env: { ...env, PATH: '/usr/bin:/bin' },
      encoding: 'utf8',
      timeout: 5000,
    }
  );
  assert.equal(login.status, 0, login.stderr);
  assert.doesNotMatch(
    step('Gate and publish GitHub Release'),
    /trap[^\n]*DOCKER_CONFIG|rm[^\n]*DOCKER_CONFIG/
  );
  assert.match(
    step('Attest the published multi-platform image'),
    /HOME: \$\{\{ env\.RELEASE_REGISTRY_HOME \}\}/
  );
  // @sigstore/oci 0.7.1 reads HOME/.docker/config.json, ignoring DOCKER_CONFIG.
  const config = JSON.parse(
    fs.readFileSync(path.join(env.RELEASE_REGISTRY_HOME, '.docker/config.json'), 'utf8')
  );
  assert.equal(config.auths['ghcr.io'].auth, 'fixture');
  const cleanup = shell('Remove registry authentication', { ...env, RUNNER_TEMP: root });
  assert.equal(cleanup.status, 0, cleanup.stderr);
  assert.equal(fs.existsSync(env.RELEASE_REGISTRY_HOME), false);
  assert.equal(fs.readFileSync(existing, 'utf8'), 'existing runner configuration');
});

test('registry cleanup runs after attestations even on failure and rejects unrelated paths', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-registry-cleanup-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.match(step('Remove registry authentication'), /if: always\(\)/);
  assert.ok(
    workflow.indexOf('name: Remove registry authentication') >
      workflow.indexOf('name: Attest the published multi-platform image')
  );
  const empty = shell('Remove registry authentication', { RUNNER_TEMP: root });
  assert.equal(empty.status, 0, empty.stderr);
  const unrelated = path.join(root, 'unrelated');
  fs.mkdirSync(unrelated);
  const rejected = shell('Remove registry authentication', {
    RUNNER_TEMP: root,
    RELEASE_REGISTRY_HOME: unrelated,
  });
  assert.notEqual(rejected.status, 0);
  assert.equal(fs.existsSync(unrelated), true);
});
