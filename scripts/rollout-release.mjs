#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  executeCloudRunRollout,
  validateCloudRunManifestSecurity,
} from './ci/cloud-run-rollout.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(HERE, '..');

const SEMVER_TAG_RE = /^v[0-9]+\.[0-9]+\.[0-9]+$/;
const SHA40_RE = /^[0-9a-f]{40}$/;
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const IMAGE_REPO_RE = /^[a-z0-9][a-z0-9._-]*(?:\/[a-z0-9][a-z0-9._-]*)+$/;
const SERVICE_ACCOUNT_RE = /^[a-zA-Z0-9._-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/;
const GCP_PROJECT_RE = /^[a-z0-9][a-z0-9:.-]{1,62}$/;
const GCP_REGION_RE = /^[a-z]+-[a-z0-9-]+$/;
const OAUTH_PLANE_RE = /^[A-Za-z0-9:_-]{1,64}$/;

const SERVICE_ACCOUNT_PLACEHOLDER = 'COMMANDER_RUN_SERVICE_ACCOUNT';
const IMAGE_PLACEHOLDER = 'REGION-docker.pkg.dev/PROJECT_ID/commander/chefgroep-commander:IMMUTABLE_TAG';

function validateHttpsUrl(raw, name) {
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`${name} must be an HTTPS URL`);
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.username ||
    parsed.password ||
    parsed.search ||
    parsed.hash
  ) {
    throw new Error(`${name} must be an HTTPS URL without credentials, query or fragment`);
  }
}

export function parseReleaseImage(rawText) {
  let data;
  try {
    data = JSON.parse(rawText);
  } catch (err) {
    throw new Error(`release-image.json is not valid JSON: ${err.message}`);
  }
  if (!data || typeof data !== 'object' || data.schema_version !== 1) {
    throw new Error('release-image.json must declare schema_version 1');
  }
  if (typeof data.image !== 'string' || !IMAGE_REPO_RE.test(data.image)) {
    throw new Error('release-image.json has an invalid image repository');
  }
  if (typeof data.tag !== 'string' || !SEMVER_TAG_RE.test(data.tag)) {
    throw new Error('release-image.json has an invalid semver tag');
  }
  if (typeof data.source_sha !== 'string' || !SHA40_RE.test(data.source_sha)) {
    throw new Error('release-image.json has an invalid source_sha');
  }
  if (typeof data.digest !== 'string' || !DIGEST_RE.test(data.digest)) {
    throw new Error('release-image.json has an invalid sha256 digest');
  }
  return {
    schema_version: 1,
    image: data.image,
    tag: data.tag,
    source_sha: data.source_sha,
    digest: data.digest,
  };
}

export function readReleaseImage(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  return parseReleaseImage(raw);
}

function extractManifestEnv(yamlText) {
  const env = Object.create(null);
  const lines = yamlText.split(/\r?\n/);
  let currentKey = null;
  for (const line of lines) {
    const nameMatch = line.match(/^\s*-\s+name:\s*([A-Z0-9_]+)\s*$/);
    if (nameMatch) {
      currentKey = nameMatch[1];
      continue;
    }
    if (currentKey) {
      const valueMatch = line.match(/^\s+value:\s*(.+?)\s*$/);
      if (valueMatch) {
        const cleaned = valueMatch[1].replace(/^['"]|['"]$/g, '');
        if (currentKey !== '__proto__' && currentKey !== 'constructor' && currentKey !== 'prototype') {
          env[currentKey] = cleaned;
        }
        currentKey = null;
      } else if (/^\s*-\s+/.test(line)) {
        currentKey = null;
      }
    }
  }
  return env;
}

function validateCloudRunOAuthEnv(yamlText) {
  const env = extractManifestEnv(yamlText);
  const required = [
    'COMMANDER_OAUTH_RESOURCE',
    'COMMANDER_OAUTH_AUTHORIZATION_SERVER',
    'COMMANDER_OAUTH_PLANE',
    'COMMANDER_OAUTH_JWKS_URL',
  ];
  for (const key of required) {
    if (!env[key]) {
      throw new Error(`rendered Cloud Run manifest is missing required env ${key}`);
    }
  }
  validateHttpsUrl(env.COMMANDER_OAUTH_RESOURCE, 'COMMANDER_OAUTH_RESOURCE');
  validateHttpsUrl(env.COMMANDER_OAUTH_AUTHORIZATION_SERVER, 'COMMANDER_OAUTH_AUTHORIZATION_SERVER');
  validateHttpsUrl(env.COMMANDER_OAUTH_JWKS_URL, 'COMMANDER_OAUTH_JWKS_URL');
  if (!OAUTH_PLANE_RE.test(env.COMMANDER_OAUTH_PLANE)) {
    throw new Error('rendered Cloud Run manifest has an invalid COMMANDER_OAUTH_PLANE');
  }
}

export function renderCloudRunManifest({ templateText, releaseImage, serviceAccount, imageRepo }) {
  if (typeof serviceAccount !== 'string' || !SERVICE_ACCOUNT_RE.test(serviceAccount)) {
    throw new Error('Cloud Run rollout requires a valid --service-account email');
  }
  const targetRepo = imageRepo || releaseImage.image;
  if (typeof targetRepo !== 'string' || !IMAGE_REPO_RE.test(targetRepo)) {
    throw new Error('Cloud Run rollout image repository is invalid');
  }
  if (!templateText.includes(SERVICE_ACCOUNT_PLACEHOLDER)) {
    throw new Error('Cloud Run template is missing serviceAccountName placeholder');
  }
  if (!templateText.includes(IMAGE_PLACEHOLDER)) {
    throw new Error('Cloud Run template is missing image placeholder');
  }

  const pinnedImage = `${targetRepo}@${releaseImage.digest}`;
  const rendered = templateText
    .replaceAll(SERVICE_ACCOUNT_PLACEHOLDER, serviceAccount)
    .replaceAll(IMAGE_PLACEHOLDER, pinnedImage);

  for (const token of [SERVICE_ACCOUNT_PLACEHOLDER, 'IMMUTABLE_TAG', 'REGION-docker.pkg.dev/PROJECT_ID']) {
    if (rendered.includes(token)) {
      throw new Error(`rendered Cloud Run manifest still contains placeholder ${token}`);
    }
  }
  validateCloudRunOAuthEnv(rendered);
  validateCloudRunManifestSecurity(rendered);
  return { rendered, pinnedImage };
}

function defaultExecRunner(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    cwd: options.cwd,
    env: options.env ?? process.env,
  });
  return {
    status: result.status ?? 1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error ?? null,
  };
}

function runCheckedCommand(execRunner, command, args, cwd) {
  const result = execRunner(command, args, { cwd });
  if (result.error) {
    throw new Error(`${command} failed to spawn: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || '').trim();
    throw new Error(
      `${command} ${args.join(' ')} exited with status ${result.status}${detail ? `: ${detail}` : ''}`
    );
  }
  return result;
}

function runMandatoryLiveSmoke(execRunner, rootDir) {
  const verifier = path.join(rootDir, 'scripts/ci/verify-public-mcp.mjs');
  const result = runCheckedCommand(
    execRunner,
    process.execPath,
    [verifier, '--internal-read-discovery'],
    rootDir
  );
  return result.stdout.trim();
}

function formatCloudRunRolloutFailure(result) {
  if (result.status === 'rolled_back' && result.rolled_back_to) {
    return `Cloud Run post-rollout live smoke failed (${result.status}, rolled back to ${result.rolled_back_to}): ${result.smoke_error}`;
  }
  const rollbackDetail = result.rollback_error
    ? `rollback error: ${result.rollback_error}`
    : 'no previous revision available for rollback';
  return `Cloud Run post-rollout live smoke failed (${result.status}; ${rollbackDetail}): ${result.smoke_error}`;
}

function runCloudRunRollout({ options, execRunner, rootDir, smokeRetries = 3, smokeDelayMs = 5000 }) {
  if (!options.releaseImage) {
    throw new Error('--target cloud-run requires --release-image <path>');
  }
  const releaseImage = readReleaseImage(options.releaseImage);
  const templatePath = options.template || path.join(rootDir, 'deploy/gcp/cloud-run-service.yaml');
  const templateText = fs.readFileSync(templatePath, 'utf8');
  const { rendered, pinnedImage } = renderCloudRunManifest({
    templateText,
    releaseImage,
    serviceAccount: options.serviceAccount,
    imageRepo: options.imageRepo,
  });

  let tempDir = null;
  const manifestPath = options.out
    ? path.resolve(options.out)
    : (() => {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-rollout-'));
        return path.join(tempDir, 'cloud-run-service.yaml');
      })();

  try {
    fs.writeFileSync(manifestPath, rendered, { encoding: 'utf8', mode: 0o600 });
    if (options.renderOnly) {
      if (options.apply) {
        throw new Error('--render-only cannot be combined with --apply');
      }
      return {
        ok: true,
        target: 'cloud-run',
        mode: 'render-only',
        tag: releaseImage.tag,
        source_sha: releaseImage.source_sha,
        pinned_image: pinnedImage,
        manifest_path: options.out ? manifestPath : null,
        smoke: 'skipped_render_only',
      };
    }

    if (!options.project || !GCP_PROJECT_RE.test(options.project)) {
      throw new Error('--target cloud-run requires a valid --project');
    }
    if (!options.region || !GCP_REGION_RE.test(options.region)) {
      throw new Error('--target cloud-run requires a valid --region');
    }

    if (!options.apply) {
      runCheckedCommand(
        execRunner,
        'gcloud',
        [
          'run',
          'services',
          'replace',
          manifestPath,
          `--project=${options.project}`,
          `--region=${options.region}`,
          '--dry-run',
          '--quiet',
        ],
        rootDir
      );
      return {
        ok: true,
        target: 'cloud-run',
        mode: 'dry-run',
        tag: releaseImage.tag,
        source_sha: releaseImage.source_sha,
        pinned_image: pinnedImage,
        dry_run: 'passed',
        smoke: 'skipped_dry_run',
      };
    }

    const verifier = path.join(rootDir, 'scripts/ci/verify-public-mcp.mjs');
    const rolloutResult = executeCloudRunRollout({
      project: options.project,
      region: options.region,
      manifestPath,
      smokeCommand: [process.execPath, verifier, '--internal-read-discovery'],
      smokeRetries,
      smokeDelayMs,
      runCommand: (command, args) => execRunner(command, args, { cwd: rootDir }),
    });
    if (!rolloutResult.ok) {
      throw new Error(formatCloudRunRolloutFailure(rolloutResult));
    }
    return {
      ok: true,
      target: 'cloud-run',
      mode: 'apply',
      tag: releaseImage.tag,
      source_sha: releaseImage.source_sha,
      pinned_image: pinnedImage,
      dry_run: 'passed',
      smoke: 'verified',
      service_url: rolloutResult.service_url,
      previous_revision: rolloutResult.previous_revision,
      new_revision: rolloutResult.new_revision,
      rolled_back_to: rolloutResult.rolled_back_to,
    };
  } finally {
    if (tempDir) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }
}

function runLinuxRollout({ options, execRunner, rootDir }) {
  if (!options.envFile) {
    throw new Error('--target linux requires --env-file <path>');
  }
  const ensureScript = path.join(rootDir, 'deploy/linux/ensure-runtime-env.mjs');
  const envCheck = runCheckedCommand(
    execRunner,
    process.execPath,
    [ensureScript, options.envFile],
    rootDir
  );
  const envLines = envCheck.stdout.split(/\r?\n/).map((line) => line.trim());
  if (!envLines.includes('oauth_jwks_configured=true')) {
    throw new Error(
      'Linux runtime env validation did not confirm oauth_jwks_configured=true; configure all four COMMANDER_OAUTH_* JWKS variables before rollout'
    );
  }

  const updateScript = path.join(rootDir, 'deploy/linux/update.sh');
  if (!options.apply) {
    const check = execRunner('bash', [updateScript, '--check'], { cwd: rootDir });
    if (check.error) {
      throw new Error(`update.sh --check failed to spawn: ${check.error.message}`);
    }
    if (check.status !== 0 && check.status !== 3) {
      const detail = (check.stderr || check.stdout || '').trim();
      throw new Error(`update.sh --check failed with status ${check.status}${detail ? `: ${detail}` : ''}`);
    }
    return {
      ok: true,
      target: 'linux',
      mode: 'check',
      oauth_jwks_configured: true,
      update_available: check.status === 3,
      smoke: 'skipped_dry_run',
    };
  }

  if (!options.confirm) {
    throw new Error('--target linux --apply requires --confirm to keep host updates opt-in');
  }
  runCheckedCommand(execRunner, 'bash', [updateScript, '--apply', '--confirm'], rootDir);
  runMandatoryLiveSmoke(execRunner, rootDir);
  return {
    ok: true,
    target: 'linux',
    mode: 'apply',
    oauth_jwks_configured: true,
    smoke: 'verified',
  };
}

export function runRollout({
  options,
  execRunner = defaultExecRunner,
  rootDir = DEFAULT_ROOT,
  smokeRetries = 3,
  smokeDelayMs = 5000,
}) {
  if (options.target === 'cloud-run') {
    return runCloudRunRollout({ options, execRunner, rootDir, smokeRetries, smokeDelayMs });
  }
  if (options.target === 'linux') {
    return runLinuxRollout({ options, execRunner, rootDir });
  }
  throw new Error('rollout requires --target cloud-run or --target linux');
}

export function parseCliArgs(argv) {
  const options = {
    target: '',
    releaseImage: '',
    template: '',
    serviceAccount: '',
    imageRepo: '',
    project: '',
    region: '',
    out: '',
    envFile: '',
    renderOnly: false,
    apply: false,
    confirm: false,
    help: false,
  };
  const valueFlags = new Map([
    ['--target', 'target'],
    ['--release-image', 'releaseImage'],
    ['--template', 'template'],
    ['--service-account', 'serviceAccount'],
    ['--image-repo', 'imageRepo'],
    ['--project', 'project'],
    ['--region', 'region'],
    ['--out', 'out'],
    ['--env-file', 'envFile'],
  ]);

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      options.help = true;
      continue;
    }
    if (arg === '--render-only') {
      options.renderOnly = true;
      continue;
    }
    if (arg === '--apply') {
      options.apply = true;
      continue;
    }
    if (arg === '--confirm') {
      options.confirm = true;
      continue;
    }
    const key = valueFlags.get(arg);
    if (!key) {
      throw new Error(`unknown argument: ${arg}`);
    }
    const next = argv[i + 1];
    if (!next || next.startsWith('-')) {
      throw new Error(`missing value for ${arg}`);
    }
    options[key] = next;
    i += 1;
  }
  return options;
}

const USAGE = [
  'Usage:',
  '  node scripts/rollout-release.mjs --target cloud-run --release-image <release-image.json> \\',
  '    --service-account <sa@project.iam.gserviceaccount.com> [--image-repo <repo>] \\',
  '    [--out <rendered.yaml>] [--render-only | --project <id> --region <region> [--apply]]',
  '',
  '  node scripts/rollout-release.mjs --target linux --env-file <runtime-env-file> [--apply --confirm]',
  '',
  'When --apply is specified, scripts/ci/verify-public-mcp.mjs --internal-read-discovery runs',
  'as a mandatory final smoke gate before reporting success.',
].join('\n');

function main(argv) {
  const options = parseCliArgs(argv);
  if (options.help) {
    process.stdout.write(`${USAGE}\n`);
    return;
  }
  const result = runRollout({ options });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`Rollout failed: ${error.message}\n`);
    process.exitCode = 1;
  }
}
