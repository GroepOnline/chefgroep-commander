#!/usr/bin/env node
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const TAG_RE = /^v[0-9]+\.[0-9]+\.[0-9]+$/;
const SHA40_RE = /^[0-9a-f]{40}$/;
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const SERVICE_NAME_RE = /^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const PROJECT_ID_RE = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
const REGION_RE = /^[a-z]+-[a-z]+[0-9]$/;
const SERVICE_ACCOUNT_RE =
  /^[a-z][a-z0-9-]{4,29}@[a-z][a-z0-9-]{4,28}[a-z0-9]\.iam\.gserviceaccount\.com$/;
const AR_IMAGE_DIGEST_RE =
  /^[a-z0-9-]+-docker\.pkg\.dev\/[a-z][a-z0-9-]{4,28}[a-z0-9]\/[a-z0-9._-]+\/[a-z0-9._-]+@sha256:[0-9a-f]{64}$/;
const REVISION_RE = /^[a-z0-9][a-z0-9-]{0,127}$/;

const SERVICE_ACCOUNT_PLACEHOLDER = 'COMMANDER_RUN_SERVICE_ACCOUNT';
const IMAGE_PLACEHOLDER =
  'REGION-docker.pkg.dev/PROJECT_ID/commander/chefgroep-commander:IMMUTABLE_TAG';

const REQUIRED_OAUTH_ENV = Object.freeze([
  ['COMMANDER_OAUTH_RESOURCE', 'https://commander.chefgroep.online/mcp'],
  ['COMMANDER_OAUTH_AUTHORIZATION_SERVER', 'https://auth.chefgroep.online'],
  ['COMMANDER_OAUTH_PLANE', 'internal'],
  ['COMMANDER_OAUTH_JWKS_URL', 'https://auth.chefgroep.online/.well-known/jwks.json'],
]);

function parseFlags(argv) {
  const flags = Object.create(null);
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) throw new Error(`unexpected positional argument: ${arg}`);
    const eq = arg.indexOf('=');
    const key = eq >= 0 ? arg.slice(2, eq) : arg.slice(2);
    if (!key || key === '__proto__' || key === 'constructor' || key === 'prototype') {
      throw new Error(`invalid flag: ${arg}`);
    }
    if (eq >= 0) {
      flags[key] = arg.slice(eq + 1);
    } else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
      flags[key] = argv[i + 1];
      i += 1;
    } else {
      flags[key] = 'true';
    }
  }
  return flags;
}

export function resolveContainedPath(rawPath, allowedBases, label) {
  assert.ok(typeof rawPath === 'string' && rawPath.trim().length > 0, `${label} is required`);
  assert.ok(!rawPath.includes('\0'), `${label} must not contain null bytes`);
  const resolved = path.resolve(rawPath);
  for (const base of allowedBases) {
    if (!base) continue;
    const resolvedBase = path.resolve(base);
    const prefix = resolvedBase.endsWith(path.sep) ? resolvedBase : `${resolvedBase}${path.sep}`;
    const rel = path.relative(resolvedBase, resolved);
    if (
      resolved.startsWith(prefix) &&
      rel.length > 0 &&
      !rel.startsWith('..') &&
      !path.isAbsolute(rel)
    ) {
      return resolved;
    }
  }
  throw new Error(`${label} escapes allowed base directories: ${rawPath}`);
}

function appendGithubOutput(outputPath, entries) {
  if (!outputPath) return;
  const lines = Object.entries(entries).map(([key, value]) => {
    const text = String(value);
    if (text.includes('\n') || text.includes('\r')) {
      throw new Error(`multiline output refused for ${key}`);
    }
    return `${key}=${text}`;
  });
  fs.appendFileSync(outputPath, `${lines.join('\n')}\n`, 'utf8');
}

async function githubApiGet({ fetchImpl, url, token, accept = 'application/vnd.github+json' }) {
  const headers = {
    Accept: accept,
    'User-Agent': 'chefgroep-commander-cloud-run-rollout',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetchImpl(url, { headers, signal: AbortSignal.timeout(15_000) });
  if (!response.ok) {
    throw new Error(`GitHub API ${response.status} for ${url}`);
  }
  return response;
}

async function listAllReleases({ fetchImpl, apiBase, repo, token }) {
  const releases = [];
  for (let page = 1; page <= 20; page += 1) {
    const url = `${apiBase}/repos/${repo}/releases?per_page=100&page=${page}`;
    const res = await githubApiGet({ fetchImpl, url, token });
    const batch = await res.json();
    if (!Array.isArray(batch)) throw new Error('expected array from releases API');
    releases.push(...batch);
    if (batch.length < 100) break;
  }
  return releases;
}

function validateReleaseImageReceipt(receipt, { expectedImage, expectedTag }) {
  assert.equal(receipt?.schema_version, 1, 'release-image.json schema_version must be 1');
  assert.equal(receipt?.image, expectedImage, `release-image.json image must be ${expectedImage}`);
  assert.equal(receipt?.tag, expectedTag, `release-image.json tag must be ${expectedTag}`);
  assert.match(String(receipt?.source_sha ?? ''), SHA40_RE, 'invalid release-image.json source_sha');
  assert.match(String(receipt?.digest ?? ''), DIGEST_RE, 'invalid release-image.json digest');
  return {
    sourceImage: receipt.image,
    releaseTag: receipt.tag,
    sourceSha: receipt.source_sha,
    imageDigest: receipt.digest,
  };
}

function selectReleaseForWorkflowRun(releases, { runCreatedAt, runUpdatedAt }) {
  const startMs = Date.parse(runCreatedAt) - 60_000;
  const endMs = Date.parse(runUpdatedAt) + 60_000;
  assert.ok(Number.isFinite(startMs) && Number.isFinite(endMs), 'invalid workflow_run timestamps');
  const candidates = releases.filter((rel) => {
    if (!rel || rel.draft || rel.prerelease) return false;
    if (rel.author?.login !== 'github-actions[bot]') return false;
    if (!TAG_RE.test(String(rel.tag_name ?? ''))) return false;
    const publishedMs = Date.parse(rel.published_at ?? '');
    return Number.isFinite(publishedMs) && publishedMs >= startMs && publishedMs <= endMs;
  });
  if (candidates.length !== 1) {
    throw new Error(
      `expected exactly one published release for workflow_run window, found ${candidates.length}`
    );
  }
  return candidates[0];
}

export async function resolveRelease({
  eventName,
  repo,
  releaseTag = '',
  workflowRunId = '',
  workflowRunCreatedAt = '',
  workflowRunUpdatedAt = '',
  token = '',
  apiBase = 'https://api.github.com',
  fetchImpl = fetch,
}) {
  assert.match(repo, /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/, 'invalid GitHub repository');
  const expectedImage = `ghcr.io/${repo.toLowerCase()}`;

  if (eventName === 'workflow_run') {
    assert.match(String(workflowRunId), /^[0-9]+$/, 'workflow_run id must be numeric');
    const jobsUrl = `${apiBase}/repos/${repo}/actions/runs/${workflowRunId}/jobs?per_page=100`;
    const jobsRes = await githubApiGet({ fetchImpl, url: jobsUrl, token });
    const jobsPayload = await jobsRes.json();
    const jobs = Array.isArray(jobsPayload?.jobs) ? jobsPayload.jobs : [];
    const publishJob = jobs.find(
      (job) => job?.name === 'Publish verified release' || job?.name === 'publish'
    );
    if (!publishJob || publishJob.conclusion === 'skipped') {
      return {
        deployApplicable: false,
        reason: 'triggering release-artifact run was a preview build without a published release',
      };
    }
    if (publishJob.conclusion !== 'success') {
      throw new Error(
        `refusing deployment: publish job concluded with ${publishJob.conclusion ?? 'unknown'}`
      );
    }
  } else if (eventName === 'workflow_dispatch' || eventName === 'workflow_call') {
    assert.match(releaseTag, TAG_RE, `release_tag must match v<semver>: ${releaseTag}`);
  } else {
    throw new Error(`unsupported event_name: ${eventName}`);
  }

  const releases = await listAllReleases({ fetchImpl, apiBase, repo, token });
  let release;
  if (eventName === 'workflow_dispatch' || eventName === 'workflow_call') {
    const matches = releases.filter((rel) => rel?.tag_name === releaseTag);
    if (matches.length !== 1) {
      throw new Error(`expected exactly one GitHub Release for ${releaseTag}, found ${matches.length}`);
    }
    release = matches[0];
  } else {
    release = selectReleaseForWorkflowRun(releases, {
      runCreatedAt: workflowRunCreatedAt,
      runUpdatedAt: workflowRunUpdatedAt,
    });
  }

  if (release.draft || release.prerelease || release.author?.login !== 'github-actions[bot]') {
    throw new Error(`release ${release.tag_name} is not a verified published bot release`);
  }
  const assets = Array.isArray(release.assets) ? release.assets : [];
  const imageAsset = assets.find(
    (asset) => asset?.name === 'release-image.json' && asset?.state === 'uploaded'
  );
  if (!imageAsset || !Number.isSafeInteger(imageAsset.id)) {
    throw new Error(`release ${release.tag_name} is missing uploaded release-image.json`);
  }

  const assetUrl = `${apiBase}/repos/${repo}/releases/assets/${imageAsset.id}`;
  const assetRes = await githubApiGet({
    fetchImpl,
    url: assetUrl,
    token,
    accept: 'application/octet-stream',
  });
  const receipt = await assetRes.json();
  const validated = validateReleaseImageReceipt(receipt, {
    expectedImage,
    expectedTag: release.tag_name,
  });
  return {
    deployApplicable: true,
    ...validated,
  };
}

export function renderCloudRunManifest({ templateText, serviceAccount, imageRef }) {
  assert.match(
    serviceAccount,
    SERVICE_ACCOUNT_RE,
    'service account must be a valid GCP service account email'
  );
  assert.match(
    imageRef,
    AR_IMAGE_DIGEST_RE,
    'imageRef must be a pinned Artifact Registry @sha256:... digest reference'
  );
  assert.ok(
    templateText.includes(SERVICE_ACCOUNT_PLACEHOLDER),
    'template missing service account placeholder'
  );
  assert.ok(templateText.includes(IMAGE_PLACEHOLDER), 'template missing image placeholder');

  const rendered = templateText
    .replaceAll(SERVICE_ACCOUNT_PLACEHOLDER, serviceAccount)
    .replaceAll(IMAGE_PLACEHOLDER, imageRef);

  for (const forbidden of [
    SERVICE_ACCOUNT_PLACEHOLDER,
    'IMMUTABLE_TAG',
    'REGION-docker.pkg.dev',
    'PROJECT_ID',
  ]) {
    assert.ok(!rendered.includes(forbidden), `unreplaced placeholder remains: ${forbidden}`);
  }
  for (const [envName, envValue] of REQUIRED_OAUTH_ENV) {
    assert.ok(rendered.includes(`name: ${envName}`), `missing required OAuth env var ${envName}`);
    assert.ok(rendered.includes(`value: ${envValue}`), `missing required OAuth value for ${envName}`);
  }
  assert.ok(
    rendered.includes('secretName: commander-gateway-bearer'),
    'Secret Manager volume mount missing from rendered manifest'
  );
  assert.ok(
    rendered.includes('mountPath: /run/secrets/commander-bearer'),
    'Secret Manager mount path missing from rendered manifest'
  );
  assert.doesNotMatch(rendered, /Bearer\s+[A-Za-z0-9._-]{12,}/i, 'raw bearer token forbidden');
  return rendered;
}

export function extractServingRevision(serviceDoc) {
  const traffic = Array.isArray(serviceDoc?.status?.traffic) ? serviceDoc.status.traffic : [];
  const active = traffic
    .filter((entry) => Number(entry?.percent) > 0 && typeof entry?.revisionName === 'string')
    .sort((a, b) => Number(b.percent) - Number(a.percent));
  if (active.length > 0 && REVISION_RE.test(active[0].revisionName)) {
    return active[0].revisionName;
  }
  const latest = serviceDoc?.status?.latestReadyRevisionName;
  if (typeof latest === 'string' && REVISION_RE.test(latest)) {
    return latest;
  }
  return null;
}

function defaultRunCommand(command, args, options = {}) {
  const res = spawnSync(command, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...options,
  });
  return {
    status: res.status ?? 1,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? '',
    error: res.error ?? null,
  };
}

function sleepSync(ms) {
  if (ms <= 0) return;
  const view = new Int32Array(new SharedArrayBuffer(4));
  Atomics.wait(view, 0, 0, ms);
}

function runGcloudOrThrow(runCommand, args, label) {
  const res = runCommand('gcloud', args);
  if (res.error || res.status !== 0) {
    const detail = res.stderr.trim() || res.stdout.trim() || res.error?.message || `exit ${res.status}`;
    throw new Error(`${label} failed: ${detail}`);
  }
  return res.stdout;
}

export function executeCloudRunRollout({
  service = 'chefgroep-commander-gateway',
  project,
  region,
  manifestPath,
  smokeCommand = ['node', 'scripts/ci/verify-public-mcp.mjs', '--internal-read-discovery'],
  smokeRetries = 3,
  smokeDelayMs = 5000,
  runCommand = defaultRunCommand,
}) {
  assert.match(service, SERVICE_NAME_RE, 'invalid Cloud Run service name');
  assert.match(project, PROJECT_ID_RE, 'invalid GCP project id');
  assert.match(region, REGION_RE, 'invalid GCP region');
  assert.ok(fs.existsSync(manifestPath), `rendered manifest not found: ${manifestPath}`);
  assert.ok(Number.isInteger(smokeRetries) && smokeRetries >= 1, 'smokeRetries must be >= 1');

  let previousRevision = null;
  const describeBefore = runCommand('gcloud', [
    'run',
    'services',
    'describe',
    service,
    `--project=${project}`,
    `--region=${region}`,
    '--format=json',
    '--quiet',
  ]);
  if (!describeBefore.error && describeBefore.status === 0 && describeBefore.stdout.trim()) {
    previousRevision = extractServingRevision(JSON.parse(describeBefore.stdout));
  }

  runGcloudOrThrow(
    runCommand,
    [
      'run',
      'services',
      'replace',
      manifestPath,
      `--project=${project}`,
      `--region=${region}`,
      '--dry-run',
      '--quiet',
    ],
    'gcloud run services replace --dry-run'
  );

  runGcloudOrThrow(
    runCommand,
    [
      'run',
      'services',
      'replace',
      manifestPath,
      `--project=${project}`,
      `--region=${region}`,
      '--quiet',
    ],
    'gcloud run services replace'
  );

  const listOut = runGcloudOrThrow(
    runCommand,
    [
      'run',
      'services',
      'list',
      `--project=${project}`,
      `--region=${region}`,
      `--filter=metadata.name:${service}`,
      '--limit=1',
      '--format=json(metadata.name,status.url,status.latestReadyRevisionName)',
      '--quiet',
    ],
    'gcloud run services list'
  );
  const listed = JSON.parse(listOut || '[]');
  const deployed = Array.isArray(listed) ? listed[0] : null;
  const newRevision = deployed?.status?.latestReadyRevisionName ?? null;
  const serviceUrl = deployed?.status?.url ?? null;

  let smokePassed = false;
  let lastSmokeOutput = '';
  let lastSmokeError = '';
  for (let attempt = 1; attempt <= smokeRetries; attempt += 1) {
    const res = runCommand(smokeCommand[0], smokeCommand.slice(1));
    if (!res.error && res.status === 0) {
      smokePassed = true;
      lastSmokeOutput = res.stdout.trim();
      break;
    }
    lastSmokeError = res.stderr.trim() || res.stdout.trim() || res.error?.message || `exit ${res.status}`;
    if (attempt < smokeRetries) {
      sleepSync(smokeDelayMs);
    }
  }

  if (smokePassed) {
    let smokeResult = null;
    try {
      smokeResult = JSON.parse(lastSmokeOutput);
    } catch {
      smokeResult = { raw: lastSmokeOutput };
    }
    return {
      ok: true,
      status: 'verified',
      service,
      project,
      region,
      service_url: serviceUrl,
      previous_revision: previousRevision,
      new_revision: newRevision,
      rolled_back_to: null,
      smoke_result: smokeResult,
    };
  }

  let rolledBackTo = null;
  let rollbackError = null;
  if (previousRevision && previousRevision !== newRevision) {
    try {
      runGcloudOrThrow(
        runCommand,
        [
          'run',
          'services',
          'update-traffic',
          service,
          `--project=${project}`,
          `--region=${region}`,
          `--to-revisions=${previousRevision}=100`,
          '--quiet',
        ],
        'gcloud run services update-traffic rollback'
      );
      const afterRollbackOut = runGcloudOrThrow(
        runCommand,
        [
          'run',
          'services',
          'describe',
          service,
          `--project=${project}`,
          `--region=${region}`,
          '--format=json',
          '--quiet',
        ],
        'gcloud run services describe after rollback'
      );
      const activeAfter = extractServingRevision(JSON.parse(afterRollbackOut));
      if (activeAfter !== previousRevision) {
        throw new Error(
          `traffic readback mismatch after rollback: expected ${previousRevision}, got ${activeAfter}`
        );
      }
      rolledBackTo = previousRevision;
    } catch (err) {
      rollbackError = err instanceof Error ? err.message : String(err);
    }
  }

  return {
    ok: false,
    status: rolledBackTo ? 'rolled_back' : 'failed_no_rollback',
    service,
    project,
    region,
    service_url: serviceUrl,
    previous_revision: previousRevision,
    new_revision: newRevision,
    rolled_back_to: rolledBackTo,
    smoke_error: lastSmokeError,
    rollback_error: rollbackError,
  };
}

async function runCli(argv) {
  const [command, ...rest] = argv;
  const flags = parseFlags(rest);

  if (command === 'resolve-release') {
    const resolved = await resolveRelease({
      eventName: flags['event-name'] || process.env.GITHUB_EVENT_NAME || '',
      repo: flags.repo || process.env.GITHUB_REPOSITORY || '',
      releaseTag: flags['release-tag'] || '',
      workflowRunId: flags['workflow-run-id'] || '',
      workflowRunCreatedAt: flags['workflow-run-created-at'] || '',
      workflowRunUpdatedAt: flags['workflow-run-updated-at'] || '',
      token: process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '',
    });
    appendGithubOutput(process.env.GITHUB_OUTPUT, {
      deploy_applicable: resolved.deployApplicable ? 'true' : 'false',
      ...(resolved.deployApplicable
        ? {
            release_tag: resolved.releaseTag,
            source_sha: resolved.sourceSha,
            source_image: resolved.sourceImage,
            image_digest: resolved.imageDigest,
          }
        : {}),
    });
    process.stdout.write(`${JSON.stringify(resolved, null, 2)}\n`);
    return;
  }

  if (command === 'render-manifest') {
    const allowedTemplateBases = [REPO_ROOT, process.cwd(), os.tmpdir(), process.env.RUNNER_TEMP];
    const allowedOutputBases = [process.env.RUNNER_TEMP, os.tmpdir(), process.cwd()];
    const templatePath = resolveContainedPath(
      flags.template || 'deploy/gcp/cloud-run-service.yaml',
      allowedTemplateBases,
      '--template'
    );
    const outputPath = resolveContainedPath(flags.output || '', allowedOutputBases, '--output');
    const templateText = fs.readFileSync(templatePath, 'utf8');
    const rendered = renderCloudRunManifest({
      templateText,
      serviceAccount: flags['service-account'] || '',
      imageRef: flags['image-ref'] || '',
    });
    fs.mkdirSync(path.dirname(outputPath), { recursive: true });
    fs.writeFileSync(outputPath, rendered, { encoding: 'utf8', mode: 0o600 });
    process.stdout.write(`${JSON.stringify({ rendered: outputPath }, null, 2)}\n`);
    return;
  }

  if (command === 'rollout') {
    const allowedWorkBases = [process.env.RUNNER_TEMP, os.tmpdir(), process.cwd()];
    const manifestPath = resolveContainedPath(flags.manifest || '', allowedWorkBases, '--manifest');
    const receiptPath = flags['receipt-out']
      ? resolveContainedPath(flags['receipt-out'], allowedWorkBases, '--receipt-out')
      : '';
    const result = executeCloudRunRollout({
      service: flags.service || 'chefgroep-commander-gateway',
      project: flags.project || '',
      region: flags.region || '',
      manifestPath,
      smokeRetries: flags['smoke-retries'] ? Number(flags['smoke-retries']) : 3,
      smokeDelayMs: flags['smoke-delay-ms'] ? Number(flags['smoke-delay-ms']) : 5000,
    });
    if (receiptPath) {
      fs.mkdirSync(path.dirname(receiptPath), { recursive: true });
      fs.writeFileSync(receiptPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8');
    }
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    if (!result.ok) {
      process.exitCode = 1;
    }
    return;
  }

  throw new Error(
    'Usage: node scripts/ci/cloud-run-rollout.mjs <resolve-release|render-manifest|rollout> [flags]'
  );
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`Cloud Run rollout failed: ${error.message}\n`);
    process.exitCode = 1;
  });
}
