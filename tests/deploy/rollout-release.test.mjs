import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  parseCliArgs,
  parseReleaseImage,
  renderCloudRunManifest,
  runRollout,
} from '../../scripts/rollout-release.mjs';

const REPO_ROOT = path.resolve(import.meta.dirname, '../..');
const TEMPLATE_PATH = path.join(REPO_ROOT, 'deploy/gcp/cloud-run-service.yaml');
const TEMPLATE_TEXT = fs.readFileSync(TEMPLATE_PATH, 'utf8');

const VALID_RELEASE_IMAGE = {
  schema_version: 1,
  image: 'ghcr.io/groeponline/chefgroep-commander',
  tag: 'v0.3.11',
  source_sha: 'a'.repeat(40),
  digest: `sha256:${'b'.repeat(64)}`,
};

const VALID_SA = 'commander-gateway@chefgroep-prod.iam.gserviceaccount.com';

test('parseReleaseImage accepts valid release-image.json and rejects malformed inputs', () => {
  const parsed = parseReleaseImage(JSON.stringify(VALID_RELEASE_IMAGE));
  assert.equal(parsed.tag, 'v0.3.11');
  assert.equal(parsed.digest, VALID_RELEASE_IMAGE.digest);

  for (const [mutator, expected] of [
    [() => 'not-json', /not valid JSON/],
    [(d) => ({ ...d, schema_version: 2 }), /schema_version 1/],
    [(d) => ({ ...d, image: 'INVALID UPPER/repo' }), /invalid image repository/],
    [(d) => ({ ...d, tag: '0.3.11' }), /invalid semver tag/],
    [(d) => ({ ...d, source_sha: 'abc' }), /invalid source_sha/],
    [(d) => ({ ...d, digest: 'sha256:short' }), /invalid sha256 digest/],
  ]) {
    const raw =
      typeof mutator === 'function' && mutator.length === 0
        ? mutator()
        : JSON.stringify(mutator(VALID_RELEASE_IMAGE));
    assert.throws(() => parseReleaseImage(raw), expected);
  }
});

test('renderCloudRunManifest pins digest, replaces placeholders, and validates OAuth JWKS env', () => {
  const { rendered, pinnedImage } = renderCloudRunManifest({
    templateText: TEMPLATE_TEXT,
    releaseImage: VALID_RELEASE_IMAGE,
    serviceAccount: VALID_SA,
  });
  assert.equal(pinnedImage, `${VALID_RELEASE_IMAGE.image}@${VALID_RELEASE_IMAGE.digest}`);
  assert.ok(rendered.includes(`serviceAccountName: ${VALID_SA}`));
  assert.ok(rendered.includes(`image: ${pinnedImage}`));
  assert.ok(!rendered.includes('COMMANDER_RUN_SERVICE_ACCOUNT'));
  assert.ok(!rendered.includes('IMMUTABLE_TAG'));

  const mirrored = renderCloudRunManifest({
    templateText: TEMPLATE_TEXT,
    releaseImage: VALID_RELEASE_IMAGE,
    serviceAccount: VALID_SA,
    imageRepo: 'europe-west4-docker.pkg.dev/chefgroep-prod/commander/chefgroep-commander',
  });
  assert.equal(
    mirrored.pinnedImage,
    `europe-west4-docker.pkg.dev/chefgroep-prod/commander/chefgroep-commander@${VALID_RELEASE_IMAGE.digest}`
  );

  const withoutJwks = TEMPLATE_TEXT.replace(
    /COMMANDER_OAUTH_JWKS_URL/g,
    'COMMANDER_OTHER_URL'
  );
  assert.throws(
    () =>
      renderCloudRunManifest({
        templateText: withoutJwks,
        releaseImage: VALID_RELEASE_IMAGE,
        serviceAccount: VALID_SA,
      }),
    /missing required env COMMANDER_OAUTH_JWKS_URL/
  );
});

test('cloud-run rollout runs mandatory dry-run before apply and mandatory live smoke after apply', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-rollout-test-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const releaseImagePath = path.join(tmpDir, 'release-image.json');
  const outPath = path.join(tmpDir, 'rendered.yaml');
  fs.writeFileSync(releaseImagePath, JSON.stringify(VALID_RELEASE_IMAGE));

  const calls = [];
  const execRunner = (command, args) => {
    calls.push({ command, args });
    return { status: 0, stdout: '{"ok":true}\n', stderr: '', error: null };
  };

  const dryRunResult = runRollout({
    options: parseCliArgs([
      '--target',
      'cloud-run',
      '--release-image',
      releaseImagePath,
      '--service-account',
      VALID_SA,
      '--project',
      'chefgroep-prod',
      '--region',
      'europe-west4',
      '--out',
      outPath,
    ]),
    execRunner,
    rootDir: REPO_ROOT,
  });
  assert.equal(dryRunResult.mode, 'dry-run');
  assert.equal(dryRunResult.smoke, 'skipped_dry_run');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, 'gcloud');
  assert.ok(calls[0].args.includes('--dry-run'));
  assert.ok(fs.existsSync(outPath));

  calls.length = 0;
  const applyResult = runRollout({
    options: parseCliArgs([
      '--target',
      'cloud-run',
      '--release-image',
      releaseImagePath,
      '--service-account',
      VALID_SA,
      '--project',
      'chefgroep-prod',
      '--region',
      'europe-west4',
      '--apply',
    ]),
    execRunner,
    rootDir: REPO_ROOT,
  });
  assert.equal(applyResult.mode, 'apply');
  assert.equal(applyResult.smoke, 'verified');
  assert.equal(calls.length, 3);
  assert.equal(calls[0].command, 'gcloud');
  assert.ok(calls[0].args.includes('--dry-run'));
  assert.equal(calls[1].command, 'gcloud');
  assert.ok(!calls[1].args.includes('--dry-run'));
  assert.equal(calls[2].command, process.execPath);
  assert.ok(calls[2].args[0].endsWith('scripts/ci/verify-public-mcp.mjs'));
  assert.equal(calls[2].args[1], '--internal-read-discovery');
});

test('cloud-run rollout fails closed when post-rollout live smoke fails', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-rollout-smoke-fail-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const releaseImagePath = path.join(tmpDir, 'release-image.json');
  fs.writeFileSync(releaseImagePath, JSON.stringify(VALID_RELEASE_IMAGE));

  const execRunner = (command) => {
    if (command === process.execPath) {
      return { status: 1, stdout: '', stderr: 'OAuth resource discovery must be HTTP 200', error: null };
    }
    return { status: 0, stdout: '', stderr: '', error: null };
  };

  assert.throws(
    () =>
      runRollout({
        options: parseCliArgs([
          '--target',
          'cloud-run',
          '--release-image',
          releaseImagePath,
          '--service-account',
          VALID_SA,
          '--project',
          'chefgroep-prod',
          '--region',
          'europe-west4',
          '--apply',
        ]),
        execRunner,
        rootDir: REPO_ROOT,
      }),
    /exited with status 1: OAuth resource discovery must be HTTP 200/
  );
});

test('linux rollout requires oauth_jwks_configured=true, --confirm on apply, and runs live smoke', () => {
  const missingJwksRunner = () => ({
    status: 0,
    stdout: 'device_identity_source=existing\njobs_dir_added=false\noauth_jwks_configured=false\n',
    stderr: '',
    error: null,
  });
  assert.throws(
    () =>
      runRollout({
        options: parseCliArgs(['--target', 'linux', '--env-file', '/tmp/commander.env']),
        execRunner: missingJwksRunner,
        rootDir: REPO_ROOT,
      }),
    /oauth_jwks_configured=true/
  );

  const okEnvRunner = (command, args) => {
    if (args[0].endsWith('ensure-runtime-env.mjs')) {
      return {
        status: 0,
        stdout: 'device_identity_source=existing\njobs_dir_added=false\noauth_jwks_configured=true\n',
        stderr: '',
        error: null,
      };
    }
    if (args[0].endsWith('update.sh') && args[1] === '--check') {
      return { status: 3, stdout: '{"latest_tag":"v0.3.11"}\n', stderr: '', error: null };
    }
    return { status: 0, stdout: '{"ok":true}\n', stderr: '', error: null };
  };

  const checkResult = runRollout({
    options: parseCliArgs(['--target', 'linux', '--env-file', '/tmp/commander.env']),
    execRunner: okEnvRunner,
    rootDir: REPO_ROOT,
  });
  assert.equal(checkResult.mode, 'check');
  assert.equal(checkResult.update_available, true);

  assert.throws(
    () =>
      runRollout({
        options: parseCliArgs(['--target', 'linux', '--env-file', '/tmp/commander.env', '--apply']),
        execRunner: okEnvRunner,
        rootDir: REPO_ROOT,
      }),
    /requires --confirm/
  );

  const calls = [];
  const applyRunner = (command, args) => {
    calls.push({ command, args });
    return okEnvRunner(command, args);
  };
  const applyResult = runRollout({
    options: parseCliArgs([
      '--target',
      'linux',
      '--env-file',
      '/tmp/commander.env',
      '--apply',
      '--confirm',
    ]),
    execRunner: applyRunner,
    rootDir: REPO_ROOT,
  });
  assert.equal(applyResult.mode, 'apply');
  assert.equal(applyResult.smoke, 'verified');
  assert.equal(calls.length, 3);
  assert.ok(calls[0].args[0].endsWith('deploy/linux/ensure-runtime-env.mjs'));
  assert.deepEqual(calls[1].args.slice(1), ['--apply', '--confirm']);
  assert.ok(calls[2].args[0].endsWith('scripts/ci/verify-public-mcp.mjs'));
  assert.equal(calls[2].args[1], '--internal-read-discovery');
});
