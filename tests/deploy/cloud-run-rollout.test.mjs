import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import {
  executeCloudRunRollout,
  extractServingRevision,
  renderCloudRunManifest,
  resolveContainedPath,
  resolveRelease,
} from '../../scripts/ci/cloud-run-rollout.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const WORKFLOW_PATH = path.join(REPO_ROOT, '.github/workflows/deploy-cloud-run.yml');
const TEMPLATE_PATH = path.join(REPO_ROOT, 'deploy/gcp/cloud-run-service.yaml');

const SAMPLE_SHA = '053c50f229ca60ad9c0f2ed6b5c3a55759a45b2a';
const SAMPLE_DIGEST = `sha256:${'a'.repeat(64)}`;
const SAMPLE_SA = 'commander-gateway@chefgroep-prod.iam.gserviceaccount.com';
const SAMPLE_AR_IMAGE = `europe-west4-docker.pkg.dev/chefgroep-prod/commander/chefgroep-commander@${SAMPLE_DIGEST}`;

test('deploy-cloud-run.yml enforces WIF auth, SHA pins, minimal permissions, and immutable rollout contract', () => {
  const raw = fs.readFileSync(WORKFLOW_PATH, 'utf8');
  const doc = parse(raw);

  assert.deepEqual(doc.permissions, {});
  assert.equal(doc.on.workflow_run, undefined, 'workflow_run trigger must not be used');
  assert.equal(doc.on.pull_request_target, undefined, 'pull_request_target trigger must not be used');
  assert.equal(doc.on.workflow_call.inputs.release_tag.required, true);
  assert.equal(doc.on.workflow_dispatch.inputs.release_tag.required, true);
  assert.equal(doc.on.workflow_dispatch.inputs.runner_group.default, 'commander-ci-ephemeral');
  assert.equal(doc.concurrency['cancel-in-progress'], false);
  assert.doesNotMatch(raw, />>\s*"?\$GITHUB_(?:ENV|OUTPUT)"?/, 'shell steps must not write GITHUB_ENV/GITHUB_OUTPUT');
  assert.doesNotMatch(
    raw,
    /github\.event\.inputs\.runner_group/,
    'workflow_call and workflow_dispatch must read inputs.runner_group, not github.event.inputs.runner_group'
  );
  assert.match(raw, /trap 'rm -rf -- "\$\{registry_dir:-\}"' EXIT/);

  const { resolve, deploy } = doc.jobs;
  assert.ok(resolve && deploy, 'resolve and deploy jobs must exist');
  for (const [jobName, job] of Object.entries({ resolve, deploy })) {
    assert.equal(
      job['runs-on'].group,
      "${{ inputs.runner_group || vars.COMMANDER_CI_RUNNER_GROUP || 'commander-ci-ephemeral' }}",
      `${jobName} job must read inputs.runner_group for runs-on.group`
    );
    assert.equal(
      job['runs-on'].labels,
      "${{ (inputs.runner_group || vars.COMMANDER_CI_RUNNER_GROUP) == 'chefgroep-ci-ephemeral' && 'chefgroep-ci-oci' || 'commander-ci-oci' }}",
      `${jobName} job must read inputs.runner_group for runs-on.labels`
    );
  }
  assert.equal(deploy.environment, 'production');
  assert.deepEqual(deploy.permissions, {
    contents: 'read',
    packages: 'read',
    'id-token': 'write',
  });

  const authStep = deploy.steps.find((s) =>
    String(s.uses || '').startsWith('google-github-actions/auth@')
  );
  assert.ok(authStep, 'must authenticate via google-github-actions/auth');
  assert.match(authStep.uses, /@[0-9a-f]{40}$/);
  assert.ok(authStep.with?.workload_identity_provider, 'must use Workload Identity Federation');
  assert.ok(authStep.with?.service_account, 'must use dedicated deployer service account');
  assert.equal(authStep.with?.credentials_json, undefined, 'static JSON keys are forbidden');
  assert.doesNotMatch(raw, /credentials_json|GOOGLE_APPLICATION_CREDENTIALS_JSON/);

  const gcloudStep = deploy.steps.find((s) =>
    String(s.uses || '').startsWith('google-github-actions/setup-gcloud@')
  );
  assert.ok(gcloudStep, 'must set up gcloud via SHA-pinned setup-gcloud');
  assert.match(gcloudStep.uses, /@[0-9a-f]{40}$/);

  assert.match(raw, /scripts\/ci\/install-ci-tool\.sh crane/);
  assert.match(raw, /crane copy/);
  assert.match(raw, /cloud-run-rollout\.mjs render-manifest/);
  assert.match(raw, /cloud-run-rollout\.mjs rollout/);

  const linter = spawnSync('python3', ['scripts/lint_workflow_policy.py', '--check', '--json'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  assert.equal(linter.status, 0, linter.stderr || linter.stdout);
});

test('resolveRelease resolves verified release-image.json on workflow_dispatch and workflow_call and rejects workflow_run', async () => {
  const receipt = {
    schema_version: 1,
    image: 'ghcr.io/groeponline/chefgroep-commander',
    tag: 'v0.3.11',
    source_sha: SAMPLE_SHA,
    digest: SAMPLE_DIGEST,
  };
  const release = {
    id: 900,
    tag_name: 'v0.3.11',
    draft: false,
    prerelease: false,
    published_at: '2027-01-01T12:00:00Z',
    author: { login: 'github-actions[bot]' },
    assets: [{ id: 777, name: 'release-image.json', state: 'uploaded' }],
  };

  const makeFetch = ({ releases = [release] } = {}) => async (url) => {
    const href = String(url);
    if (href.includes('/releases?per_page=100')) {
      return Response.json(releases);
    }
    if (href.includes('/releases/assets/777')) {
      return Response.json(receipt);
    }
    throw new Error(`unexpected fetch: ${href}`);
  };

  const dispatchRes = await resolveRelease({
    eventName: 'workflow_dispatch',
    repo: 'GroepOnline/chefgroep-commander',
    releaseTag: 'v0.3.11',
    fetchImpl: makeFetch(),
  });
  assert.equal(dispatchRes.deployApplicable, true);
  assert.equal(dispatchRes.releaseTag, 'v0.3.11');
  assert.equal(dispatchRes.imageDigest, SAMPLE_DIGEST);
  assert.equal(dispatchRes.sourceSha, SAMPLE_SHA);

  const callRes = await resolveRelease({
    eventName: 'workflow_call',
    repo: 'GroepOnline/chefgroep-commander',
    releaseTag: 'v0.3.11',
    fetchImpl: makeFetch(),
  });
  assert.equal(callRes.deployApplicable, true);
  assert.equal(callRes.releaseTag, 'v0.3.11');
  assert.equal(callRes.imageDigest, SAMPLE_DIGEST);

  await assert.rejects(
    resolveRelease({
      eventName: 'workflow_run',
      repo: 'GroepOnline/chefgroep-commander',
      releaseTag: 'v0.3.11',
      fetchImpl: makeFetch(),
    }),
    /unsupported event_name: workflow_run/
  );

  await assert.rejects(
    resolveRelease({
      eventName: 'workflow_dispatch',
      repo: 'GroepOnline/chefgroep-commander',
      releaseTag: 'v0.3.11',
      fetchImpl: makeFetch({ releases: [{ ...release, draft: true }] }),
    }),
    /not a verified published bot release/
  );

  await assert.rejects(
    resolveRelease({
      eventName: 'workflow_dispatch',
      repo: 'GroepOnline/chefgroep-commander',
      releaseTag: 'not-a-tag',
      fetchImpl: makeFetch(),
    }),
    /release_tag must match/
  );
});

test('renderCloudRunManifest renders pinned digest and preserves OAuth JWKS and Secret Manager mount', () => {
  const templateText = fs.readFileSync(TEMPLATE_PATH, 'utf8');
  const rendered = renderCloudRunManifest({
    templateText,
    serviceAccount: SAMPLE_SA,
    imageRef: SAMPLE_AR_IMAGE,
  });

  const doc = parse(rendered);
  assert.equal(doc.spec.template.spec.serviceAccountName, SAMPLE_SA);
  const container = doc.spec.template.spec.containers[0];
  assert.equal(container.image, SAMPLE_AR_IMAGE);
  const envMap = Object.fromEntries(container.env.map((e) => [e.name, e.value]));
  assert.equal(envMap.COMMANDER_OAUTH_RESOURCE, 'https://commander.chefgroep.online/mcp');
  assert.equal(envMap.COMMANDER_OAUTH_AUTHORIZATION_SERVER, 'https://auth.chefgroep.online');
  assert.equal(envMap.COMMANDER_OAUTH_PLANE, 'internal');
  assert.equal(envMap.COMMANDER_OAUTH_JWKS_URL, 'https://auth.chefgroep.online/.well-known/jwks.json');
  assert.equal(doc.spec.template.spec.volumes[0].secret.secretName, 'commander-gateway-bearer');

  assert.throws(
    () =>
      renderCloudRunManifest({
        templateText,
        serviceAccount: SAMPLE_SA,
        imageRef: 'europe-west4-docker.pkg.dev/chefgroep-prod/commander/chefgroep-commander:v0.3.11',
      }),
    /pinned Artifact Registry @sha256:/
  );
  assert.throws(
    () =>
      renderCloudRunManifest({
        templateText,
        serviceAccount: 'not-a-service-account',
        imageRef: SAMPLE_AR_IMAGE,
      }),
    /valid GCP service account email/
  );
});

test('extractServingRevision selects active traffic revision or falls back to latestReadyRevisionName', () => {
  assert.equal(
    extractServingRevision({
      status: {
        latestReadyRevisionName: 'chefgroep-commander-gateway-00009',
        traffic: [{ revisionName: 'chefgroep-commander-gateway-00008', percent: 100 }],
      },
    }),
    'chefgroep-commander-gateway-00008'
  );
  assert.equal(
    extractServingRevision({
      status: { latestReadyRevisionName: 'chefgroep-commander-gateway-00009' },
    }),
    'chefgroep-commander-gateway-00009'
  );
});

test('executeCloudRunRollout dry-runs, applies, verifies smoke, and rolls back traffic on simulated smoke failure', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-cloud-run-rollout-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const manifestPath = path.join(tmp, 'rendered.yaml');
  fs.writeFileSync(
    manifestPath,
    renderCloudRunManifest({
      templateText: fs.readFileSync(TEMPLATE_PATH, 'utf8'),
      serviceAccount: SAMPLE_SA,
      imageRef: SAMPLE_AR_IMAGE,
    }),
    'utf8'
  );

  function makeRunner({ dryRunFail = false, smokeFail = false } = {}) {
    const calls = [];
    let currentRevision = 'chefgroep-commander-gateway-00007';
    const runCommand = (cmd, args) => {
      calls.push([cmd, ...args]);
      if (cmd === 'gcloud') {
        const sub = args.slice(0, 3).join(' ');
        if (sub === 'run services describe') {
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
          return dryRunFail
            ? { status: 1, stdout: '', stderr: 'invalid manifest dry-run', error: null }
            : { status: 0, stdout: 'dry-run ok', stderr: '', error: null };
        }
        if (sub === 'run services replace') {
          currentRevision = 'chefgroep-commander-gateway-00008';
          return { status: 0, stdout: 'applied', stderr: '', error: null };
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
          return { status: 0, stdout: 'traffic updated', stderr: '', error: null };
        }
      }
      if (cmd === 'node' && args[0] === 'scripts/ci/verify-public-mcp.mjs') {
        return smokeFail
          ? {
              status: 1,
              stdout: '',
              stderr: 'Remote MCP verification failed: MCP server card must be HTTP 200',
              error: null,
            }
          : {
              status: 0,
              stdout: JSON.stringify({ oauth_discovery: 'verified', server_card: 'verified' }),
              stderr: '',
              error: null,
            };
      }
      throw new Error(`unexpected command: ${cmd} ${args.join(' ')}`);
    };
    return { calls, runCommand, getCurrentRevision: () => currentRevision };
  }

  // 1. Happy path: dry-run -> apply -> smoke passes -> no rollback.
  const happy = makeRunner();
  const happyResult = executeCloudRunRollout({
    project: 'chefgroep-prod',
    region: 'europe-west4',
    manifestPath,
    smokeRetries: 2,
    smokeDelayMs: 0,
    runCommand: happy.runCommand,
  });
  assert.equal(happyResult.ok, true);
  assert.equal(happyResult.status, 'verified');
  assert.equal(happyResult.previous_revision, 'chefgroep-commander-gateway-00007');
  assert.equal(happyResult.new_revision, 'chefgroep-commander-gateway-00008');
  assert.equal(happyResult.rolled_back_to, null);
  assert.equal(happy.getCurrentRevision(), 'chefgroep-commander-gateway-00008');
  assert.equal(
    happy.calls.some((c) => c.includes('update-traffic')),
    false
  );

  // 2. Dry-run failure stops before applying.
  const badDryRun = makeRunner({ dryRunFail: true });
  assert.throws(
    () =>
      executeCloudRunRollout({
        project: 'chefgroep-prod',
        region: 'europe-west4',
        manifestPath,
        smokeRetries: 1,
        smokeDelayMs: 0,
        runCommand: badDryRun.runCommand,
      }),
    /replace --dry-run failed/
  );
  assert.equal(badDryRun.getCurrentRevision(), 'chefgroep-commander-gateway-00007');

  // 3. Simulated smoke failure triggers automatic rollback to previous revision and fails job.
  const failedSmoke = makeRunner({ smokeFail: true });
  const rollbackResult = executeCloudRunRollout({
    project: 'chefgroep-prod',
    region: 'europe-west4',
    manifestPath,
    smokeRetries: 2,
    smokeDelayMs: 0,
    runCommand: failedSmoke.runCommand,
  });
  assert.equal(rollbackResult.ok, false);
  assert.equal(rollbackResult.status, 'rolled_back');
  assert.equal(rollbackResult.previous_revision, 'chefgroep-commander-gateway-00007');
  assert.equal(rollbackResult.new_revision, 'chefgroep-commander-gateway-00008');
  assert.equal(rollbackResult.rolled_back_to, 'chefgroep-commander-gateway-00007');
  assert.equal(rollbackResult.rollback_error, null);
  assert.match(rollbackResult.smoke_error, /MCP server card must be HTTP 200/);
  assert.equal(failedSmoke.getCurrentRevision(), 'chefgroep-commander-gateway-00007');
  assert.ok(
    failedSmoke.calls.some(
      (c) =>
        c[0] === 'gcloud' &&
        c.includes('update-traffic') &&
        c.includes('--to-revisions=chefgroep-commander-gateway-00007=100')
    ),
    'must shift 100% traffic back to previous revision'
  );
});

test('resolveContainedPath enforces base directory containment and rejects traversal', (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-rollout-contain-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  const safePath = path.join(tmp, 'nested', 'rendered.yaml');
  assert.equal(resolveContainedPath(safePath, [tmp], '--output'), path.resolve(safePath));

  assert.throws(
    () => resolveContainedPath(path.join(tmp, '..', '..', 'etc', 'passwd'), [tmp], '--output'),
    /escapes allowed base directories/
  );
  assert.throws(
    () => resolveContainedPath(`${safePath}\0bad`, [tmp], '--output'),
    /null bytes/
  );
  assert.throws(() => resolveContainedPath('', [tmp], '--output'), /is required/);
});
