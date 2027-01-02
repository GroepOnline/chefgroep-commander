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

  const repeatedPlaceholders = `${TEMPLATE_TEXT}\n# secondary-sa: COMMANDER_RUN_SERVICE_ACCOUNT\n# secondary-image: REGION-docker.pkg.dev/PROJECT_ID/commander/chefgroep-commander:IMMUTABLE_TAG\n`;
  const renderedRepeated = renderCloudRunManifest({
    templateText: repeatedPlaceholders,
    releaseImage: VALID_RELEASE_IMAGE,
    serviceAccount: VALID_SA,
  });
  assert.ok(!renderedRepeated.rendered.includes('COMMANDER_RUN_SERVICE_ACCOUNT'));
  assert.ok(!renderedRepeated.rendered.includes('IMMUTABLE_TAG'));
  assert.ok(renderedRepeated.rendered.includes(`# secondary-sa: ${VALID_SA}`));
  assert.ok(renderedRepeated.rendered.includes(`# secondary-image: ${renderedRepeated.pinnedImage}`));

  const withoutSecretVolume = TEMPLATE_TEXT.replace(
    'secretName: commander-gateway-bearer',
    'secretName: other-secret'
  );
  assert.throws(
    () =>
      renderCloudRunManifest({
        templateText: withoutSecretVolume,
        releaseImage: VALID_RELEASE_IMAGE,
        serviceAccount: VALID_SA,
      }),
    /Secret Manager volume mount missing/
  );

  const withoutMountPath = TEMPLATE_TEXT.replace(
    'mountPath: /run/secrets/commander-bearer',
    'mountPath: /tmp/other-mount'
  );
  assert.throws(
    () =>
      renderCloudRunManifest({
        templateText: withoutMountPath,
        releaseImage: VALID_RELEASE_IMAGE,
        serviceAccount: VALID_SA,
      }),
    /Secret Manager mount path missing/
  );

  const withRawBearer = `${TEMPLATE_TEXT}\n# Authorization: Bearer abcdef1234567890\n`;
  assert.throws(
    () =>
      renderCloudRunManifest({
        templateText: withRawBearer,
        releaseImage: VALID_RELEASE_IMAGE,
        serviceAccount: VALID_SA,
      }),
    /raw bearer token forbidden/
  );
});

function makeCloudRunExecRunner({
  initialRevision = 'chefgroep-commander-gateway-00007',
  nextRevision = 'chefgroep-commander-gateway-00008',
  smokeFailCount = 0,
  smokeError = 'OAuth resource discovery must be HTTP 200',
} = {}) {
  const calls = [];
  let currentRevision = initialRevision;
  let smokeAttempts = 0;

  const execRunner = (command, args) => {
    calls.push({ command, args });
    if (command === 'gcloud') {
      const sub = args.slice(0, 3).join(' ');
      if (sub === 'run services describe') {
        if (!currentRevision) {
          return { status: 1, stdout: '', stderr: 'NOT_FOUND: service does not exist', error: null };
        }
        return {
          status: 0,
          stdout: JSON.stringify({
            status: {
              latestReadyRevisionName: currentRevision,
              traffic: [{ revisionName: currentRevision, percent: 100 }],
            },
          }),
          stderr: '',
          error: null,
        };
      }
      if (sub === 'run services replace' && args.includes('--dry-run')) {
        return { status: 0, stdout: 'dry-run ok\n', stderr: '', error: null };
      }
      if (sub === 'run services replace') {
        currentRevision = nextRevision;
        return { status: 0, stdout: 'applied\n', stderr: '', error: null };
      }
      if (sub === 'run services list') {
        return {
          status: 0,
          stdout: JSON.stringify([
            {
              metadata: { name: 'chefgroep-commander-gateway' },
              status: {
                url: 'https://chefgroep-commander-gateway-xyz.a.run.app',
                latestReadyRevisionName: currentRevision,
              },
            },
          ]),
          stderr: '',
          error: null,
        };
      }
      if (sub === 'run services update-traffic') {
        const revFlag = args.find((a) => a.startsWith('--to-revisions='));
        currentRevision = revFlag.slice('--to-revisions='.length).split('=')[0];
        return { status: 0, stdout: 'traffic updated\n', stderr: '', error: null };
      }
    }
    if (command === process.execPath) {
      smokeAttempts += 1;
      if (smokeAttempts <= smokeFailCount) {
        return { status: 1, stdout: '', stderr: smokeError, error: null };
      }
      return { status: 0, stdout: '{"ok":true}\n', stderr: '', error: null };
    }
    throw new Error(`unexpected command: ${command} ${args.join(' ')}`);
  };

  return {
    calls,
    execRunner,
    getCurrentRevision: () => currentRevision,
    getSmokeAttempts: () => smokeAttempts,
  };
}

test('cloud-run rollout runs mandatory dry-run before apply and mandatory live smoke after apply', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-rollout-test-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const releaseImagePath = path.join(tmpDir, 'release-image.json');
  const outPath = path.join(tmpDir, 'rendered.yaml');
  fs.writeFileSync(releaseImagePath, JSON.stringify(VALID_RELEASE_IMAGE));

  const dryRunHarness = makeCloudRunExecRunner();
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
    execRunner: dryRunHarness.execRunner,
    rootDir: REPO_ROOT,
  });
  assert.equal(dryRunResult.mode, 'dry-run');
  assert.equal(dryRunResult.smoke, 'skipped_dry_run');
  assert.equal(dryRunHarness.calls.length, 1);
  assert.equal(dryRunHarness.calls[0].command, 'gcloud');
  assert.ok(dryRunHarness.calls[0].args.includes('--dry-run'));
  assert.ok(fs.existsSync(outPath));

  const applyHarness = makeCloudRunExecRunner();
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
    execRunner: applyHarness.execRunner,
    rootDir: REPO_ROOT,
    smokeDelayMs: 0,
  });
  assert.equal(applyResult.mode, 'apply');
  assert.equal(applyResult.smoke, 'verified');
  assert.equal(applyResult.previous_revision, 'chefgroep-commander-gateway-00007');
  assert.equal(applyResult.new_revision, 'chefgroep-commander-gateway-00008');
  assert.equal(applyResult.rolled_back_to, null);
  const dryRunCalls = applyHarness.calls.filter(
    (c) => c.command === 'gcloud' && c.args.includes('replace') && c.args.includes('--dry-run')
  );
  assert.equal(dryRunCalls.length, 1, '--apply must execute --dry-run exactly once');
  const smokeCall = applyHarness.calls.find((c) => c.command === process.execPath);
  assert.ok(smokeCall);
  assert.ok(smokeCall.args[0].endsWith('scripts/ci/verify-public-mcp.mjs'));
  assert.equal(smokeCall.args[1], '--internal-read-discovery');
});

test('cloud-run rollout retries transient smoke failures up to 3x without rolling back', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-rollout-retry-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const releaseImagePath = path.join(tmpDir, 'release-image.json');
  fs.writeFileSync(releaseImagePath, JSON.stringify(VALID_RELEASE_IMAGE));

  const harness = makeCloudRunExecRunner({ smokeFailCount: 2 });
  const result = runRollout({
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
    execRunner: harness.execRunner,
    rootDir: REPO_ROOT,
    smokeDelayMs: 0,
  });
  assert.equal(result.ok, true);
  assert.equal(result.smoke, 'verified');
  assert.equal(harness.getSmokeAttempts(), 3);
  assert.equal(harness.getCurrentRevision(), 'chefgroep-commander-gateway-00008');
  assert.equal(
    harness.calls.some((c) => c.command === 'gcloud' && c.args.includes('update-traffic')),
    false
  );
});

test('cloud-run rollout automatically rolls back traffic and fails closed on persistent smoke failure', (t) => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-rollout-smoke-fail-'));
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));
  const releaseImagePath = path.join(tmpDir, 'release-image.json');
  fs.writeFileSync(releaseImagePath, JSON.stringify(VALID_RELEASE_IMAGE));

  const rollbackHarness = makeCloudRunExecRunner({ smokeFailCount: 5 });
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
        execRunner: rollbackHarness.execRunner,
        rootDir: REPO_ROOT,
        smokeDelayMs: 0,
      }),
    /rolled_back, rolled back to chefgroep-commander-gateway-00007.*OAuth resource discovery must be HTTP 200/
  );
  assert.equal(rollbackHarness.getSmokeAttempts(), 3);
  assert.equal(rollbackHarness.getCurrentRevision(), 'chefgroep-commander-gateway-00007');
  assert.ok(
    rollbackHarness.calls.some(
      (c) =>
        c.command === 'gcloud' &&
        c.args.includes('update-traffic') &&
        c.args.includes('--to-revisions=chefgroep-commander-gateway-00007=100')
    )
  );

  // First-time Cloud Run deployment: no previous revision exists.
  const firstDeployHarness = makeCloudRunExecRunner({
    initialRevision: null,
    nextRevision: 'chefgroep-commander-gateway-00001',
    smokeFailCount: 5,
  });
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
        execRunner: firstDeployHarness.execRunner,
        rootDir: REPO_ROOT,
        smokeDelayMs: 0,
      }),
    /failed_no_rollback.*no previous revision available for rollback.*OAuth resource discovery must be HTTP 200/
  );
  assert.equal(firstDeployHarness.getSmokeAttempts(), 3);
  assert.equal(
    firstDeployHarness.calls.some((c) => c.command === 'gcloud' && c.args.includes('update-traffic')),
    false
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
