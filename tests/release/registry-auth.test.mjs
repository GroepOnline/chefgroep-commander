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

function shell(name, env, cwd) {
  const block = step(name).split('        run: |\n')[1];
  assert.ok(block, `missing shell for ${name}`);
  const script = block
    .split('\n')
    .map((line) => line.replace(/^          /, ''))
    .join('\n');
  return spawnSync('/bin/bash', ['-c', script], {
    env: { PATH: '/usr/bin:/bin', ...env },
    cwd,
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
  const removed = shell('Remove registry authentication', {
    RUNNER_TEMP: root,
    RELEASE_REGISTRY_HOME: path.join(root, 'commander-registry-home.removed'),
  });
  assert.equal(removed.status, 0, removed.stderr);
  const unrelated = path.join(root, 'unrelated');
  fs.mkdirSync(unrelated);
  const rejected = shell('Remove registry authentication', {
    RUNNER_TEMP: root,
    RELEASE_REGISTRY_HOME: unrelated,
  });
  assert.notEqual(rejected.status, 0);
  assert.equal(fs.existsSync(unrelated), true);
  for (const invalid of [
    `${root}/commander-registry-home.any/../unrelated`,
    path.join(root, 'commander-registry-home.link'),
  ]) {
    if (invalid.endsWith('.link')) fs.symlinkSync(unrelated, invalid);
    const result = shell('Remove registry authentication', {
      RUNNER_TEMP: root,
      RELEASE_REGISTRY_HOME: invalid,
    });
    assert.notEqual(result.status, 0, invalid);
    assert.equal(fs.existsSync(unrelated), true);
  }
});

test('publication verification binds all artifacts to the dispatch certificate and checks the registry digest', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-provenance-policy-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'dist'));
  fs.mkdirSync(path.join(root, 'bin'));
  for (const name of ['x64', 'arm64', 'plugin']) {
    fs.writeFileSync(path.join(root, `dist/chefgroep-commander-${name}.tar.gz`), 'fixture');
  }
  fs.writeFileSync(
    path.join(root, 'bin/gh'),
    '#!/bin/bash\nprintf "%s\\n" "$@" >> "$TRACE"\nprintf \'{"verified":true}\\n\'\n',
    { mode: 0o755 }
  );
  fs.writeFileSync(
    path.join(root, 'bin/docker'),
    '#!/bin/bash\nprintf "%s\\n" "$@" >> "$TRACE"\nprintf \'{"manifests":[]}\\n\'\n',
    { mode: 0o755 }
  );
  const trace = path.join(root, 'commands');
  const main = 'a'.repeat(40);
  const source = 'b'.repeat(40);
  const image = 'ghcr.io/groeponline/chefgroep-commander';
  const digest = `sha256:${'c'.repeat(64)}`;
  const result = shell(
    'Verify published artifact and image provenance',
    {
      PATH: `${path.join(root, 'bin')}:/usr/bin:/bin`,
      TRACE: trace,
      GITHUB_REPOSITORY: 'GroepOnline/chefgroep-commander',
      MAIN_SHA: main,
      SOURCE_SHA: source,
      RELEASE_IMAGE: image,
      RELEASE_IMAGE_DIGEST: digest,
    },
    root
  );
  assert.equal(result.status, 0, result.stderr);
  const commands = fs.readFileSync(trace, 'utf8');
  assert.equal(commands.split('attestation\nverify\n').length - 1, 4);
  assert.equal(commands.split(`--source-digest\n${main}\n`).length - 1, 4);
  assert.equal(commands.split(`--signer-digest\n${main}\n`).length - 1, 4);
  assert.equal(commands.split('--source-ref\nrefs/heads/main\n').length - 1, 4);
  // The enterprise OIDC issuer is scoped; the default issuer fails verification.
  assert.equal(
    commands.split('--cert-oidc-issuer\nhttps://token.actions.githubusercontent.com/groepteam\n')
      .length - 1,
    4
  );
  assert.ok(commands.includes(`oci://${image}@${digest}\n`));
  assert.ok(commands.includes(`manifest\ninspect\n${image}@${digest}\n`));
  assert.doesNotMatch(commands, new RegExp(source));
  assert.equal(fs.readdirSync(path.join(root, 'dist/provenance-verification')).length, 5);
  assert.doesNotMatch(result.stderr, /missing:/);
  assert.ok(
    workflow.indexOf('name: Remove registry authentication') >
      workflow.indexOf('name: Save publication verification')
  );
  assert.match(
    step('Verify published artifact and image provenance'),
    /HOME: \$\{\{ env\.RELEASE_REGISTRY_HOME \}\}/
  );
  assert.match(step('Save publication verification'), /if-no-files-found: error/);
});

test('provenance verification names a missing attestation or digest and does not echo verifier stderr', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-provenance-gap-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'dist'));
  fs.mkdirSync(path.join(root, 'bin'));
  fs.writeFileSync(path.join(root, 'dist/chefgroep-commander-x64.tar.gz'), 'fixture');
  const trace = path.join(root, 'commands');
  const image = 'ghcr.io/groeponline/chefgroep-commander';
  const digest = `sha256:${'c'.repeat(64)}`;
  const base = {
    PATH: `${path.join(root, 'bin')}:/usr/bin:/bin`,
    TRACE: trace,
    GITHUB_REPOSITORY: 'GroepOnline/chefgroep-commander',
    MAIN_SHA: 'a'.repeat(40),
    RELEASE_IMAGE: image,
  };
  fs.writeFileSync(
    path.join(root, 'bin/gh'),
    '#!/bin/bash\nprintf "%s\\n" "$@" >> "$TRACE"\necho "Error: expected Issuer to be https://token.actions.githubusercontent.com, got https://token.actions.githubusercontent.com/groepteam -- use the flag" >&2\necho "GH_TOKEN=supersecret" >&2\nexit 1\n',
    { mode: 0o755 }
  );
  fs.writeFileSync(path.join(root, 'bin/docker'), '#!/bin/bash\nexit 1\n', { mode: 0o755 });
  const issuer = shell(
    'Verify published artifact and image provenance',
    { ...base, RELEASE_IMAGE_DIGEST: digest },
    root
  );
  assert.notEqual(issuer.status, 0);
  assert.match(issuer.stderr, /subject: .*chefgroep-commander-x64\.tar\.gz/);
  assert.match(issuer.stderr, new RegExp('digest: present ' + digest.replace(':', '\\:')));
  assert.match(
    issuer.stderr,
    /missing: attestation expected Issuer to be https:\/\/token\.actions\.githubusercontent\.com, got https:\/\/token\.actions\.githubusercontent\.com\/groepteam/
  );
  assert.doesNotMatch(issuer.stderr, /supersecret|use the flag/);

  fs.writeFileSync(
    path.join(root, 'bin/gh'),
    '#!/bin/bash\necho "failed to find any attestations for GH_TOKEN=supersecret" >&2\nexit 1\n',
    { mode: 0o755 }
  );
  const absent = shell(
    'Verify published artifact and image provenance',
    { ...base, RELEASE_IMAGE_DIGEST: '' },
    root
  );
  assert.notEqual(absent.status, 0);
  assert.match(absent.stderr, /digest: missing/);
  assert.match(absent.stderr, /missing: attestation$/m);
  assert.doesNotMatch(absent.stderr, /supersecret/);

  fs.writeFileSync(path.join(root, 'bin/gh'), '#!/bin/bash\nprintf \'{"verified":true}\\n\'\n', {
    mode: 0o755,
  });
  const manifest = shell(
    'Verify published artifact and image provenance',
    { ...base, RELEASE_IMAGE_DIGEST: digest },
    root
  );
  assert.notEqual(manifest.status, 0);
  assert.match(manifest.stderr, new RegExp('subject: ' + image + '@' + digest));
  assert.match(manifest.stderr, /missing: image digest manifest/);
});

test('image publication executes the exact main repair while preserving tagged source and fails closed if absent', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-main-publisher-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'scripts'));
  const script = path.join(root, 'scripts/publish-release-images.sh');
  const git = (...args) => {
    const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Release Fixture');
  git('config', 'user.email', 'release@example.invalid');
  fs.writeFileSync(script, 'echo "stale tagged publisher"; exit 1\n');
  git('add', '.');
  git('commit', '-qm', 'immutable source');
  const source = git('rev-parse', 'HEAD');
  fs.writeFileSync(script, 'printf "reviewed repair:%s:%s\\n" "$1" "$2"\n');
  git('add', '.');
  git('commit', '-qm', 'publication repair');
  const main = git('rev-parse', 'HEAD');
  fs.unlinkSync(script);
  git('add', '.');
  git('commit', '-qm', 'missing publisher');
  const missing = git('rev-parse', 'HEAD');
  git('checkout', '-q', '--detach', source);
  const command = step('Gate and publish GitHub Release').match(
    /git show "\$MAIN_SHA:scripts\/publish-release-images\.sh" \|\n\s+bash -s --[^\n]+/
  )?.[0];
  assert.ok(command, 'publication must select the exact main script');
  for (const [dispatch, accepted] of [
    [main, true],
    [missing, false],
  ]) {
    const marker = path.join(root, `published-${dispatch}`);
    const result = spawnSync(
      '/bin/bash',
      ['-c', `set -euo pipefail\n${command}\ntouch "$MARKER"`],
      {
        cwd: root,
        encoding: 'utf8',
        timeout: 5000,
        env: {
          ...process.env,
          MAIN_SHA: dispatch,
          SOURCE_SHA: source,
          TAG: 'v0.3.0',
          GITHUB_REPOSITORY: 'fixture/commander',
          MARKER: marker,
        },
      }
    );
    assert.equal(result.status === 0, accepted, result.stderr);
    assert.equal(fs.existsSync(marker), accepted);
    if (accepted) assert.equal(result.stdout, `reviewed repair:v0.3.0:${source}\n`);
    assert.equal(git('rev-parse', 'HEAD'), source);
  }
});
