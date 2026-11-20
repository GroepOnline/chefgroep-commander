#!/usr/bin/env node
// CHE-199 publication preflight. This tool has no publishing operations.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  createReadStream,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
// GroepOnline issues scoped OIDC certificates; GitHub's default issuer rejects them.
export const ATTESTATION_OIDC_ISSUER = 'https://token.actions.githubusercontent.com/groepteam';
const TARGETS = ['x86_64-unknown-linux-gnu', 'aarch64-unknown-linux-gnu'];
const SHAPE = /^[0-9a-f]{40}$/;
const VERSION = /^v[0-9]+\.[0-9]+\.[0-9]+$/;
const DIGEST = /^sha256:[0-9a-f]{64}$/;

export function selectReleaseTag(version, override = '') {
  const semver = /^(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)\.(?:0|[1-9][0-9]*)$/;
  // Compare the entire match: `$` alone also accepts a trailing newline.
  if (typeof version !== 'string' || semver.exec(version)?.[0] !== version)
    throw Error('invalid source version');
  if (typeof override !== 'string') throw Error('invalid release tag');
  if (override === '') return 'v' + version;
  if (!override.startsWith('v') || semver.exec(override.slice(1))?.[0] !== override.slice(1))
    throw Error('invalid release tag');
  return override;
}

function run(cmd, args, options = {}) {
  const result = spawnSync(cmd, args, {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 120000,
    maxBuffer: 8 * 1024 * 1024,
    ...options,
  });
  return {
    status: result.status,
    stdout: result.stdout || '',
    stderr: result.stderr || '',
    error: result.error || null,
  };
}
export function classifyManifest(result) {
  if (result.error || !Number.isInteger(result.status)) return { status: 'untrusted' };
  if (result.status === 0) {
    try {
      const manifest = JSON.parse(result.stdout);
      if (
        !manifest ||
        typeof manifest !== 'object' ||
        Array.isArray(manifest) ||
        manifest.schemaVersion !== 2
      )
        return { status: 'mismatch' };
      return { status: 'present', manifest };
    } catch {
      return { status: 'mismatch' };
    }
  }
  if (/manifest unknown|no such manifest/i.test(result.stderr || '')) return { status: 'missing' };
  return { status: 'untrusted' };
}
export function validateIndex(body) {
  if (!Array.isArray(body?.manifests) || body.manifests.length !== 2) return false;
  if (body.manifests.some((m) => m?.platform?.os !== 'linux' || !DIGEST.test(m?.digest || '')))
    return false;
  const architectures = body.manifests.map((m) => m.platform.architecture);
  return ['amd64', 'arm64'].every((arch) => architectures.filter((a) => a === arch).length === 1);
}
export function validateAssets(assets, tag) {
  if (!VERSION.test(tag) || !Array.isArray(assets)) return null;
  const names = assets.map((a) => a?.name);
  if (
    names.some((name) => typeof name !== 'string' || /[/\\]/.test(name)) ||
    names.length !== new Set(names).size
  )
    return null;
  const native = [];
  for (const target of TARGETS) {
    const matches = names.filter(
      (n) => n.startsWith('chefgroep-commander-') && n.endsWith('-' + target + '.tar.gz')
    );
    if (matches.length !== 1) return null;
    const name = matches[0];
    if (!names.includes(name + '.sha256') || !names.includes(name + '.SHA256SUMS')) return null;
    native.push({ name, target });
  }
  const plugin = 'chefgroep-commander-plugin-' + tag + '.tar.gz';
  if (
    !names.includes(plugin) ||
    !names.includes(plugin + '.sha256') ||
    !names.includes('release-image.json')
  )
    return null;
  return { native, plugin };
}
export function sidecarHash(contents, filename) {
  const match = /^([a-f0-9]{64})  ([^\r\n]+)\r?\n?$/.exec(contents);
  return match && match[2] === basename(filename) ? match[1] : null;
}
export function resultStatus(states) {
  if (!states.length) return 'untrusted';
  for (const status of ['mismatch', 'untrusted', 'missing'])
    if (states.includes(status)) return status;
  return states.every((s) => s === 'present') ? 'ready' : 'untrusted';
}
// Keep absence (`missing`) for a real unpublished release or manifest.
// A failed attestation stays `untrusted` and names the gap without echoing
// verifier stderr, which can carry tokens.
export function attestationGap(result) {
  if (!result || result.error || !Number.isInteger(result.status))
    return { status: 'untrusted', reason: 'attestation verification unavailable' };
  if (result.status === 0) return { status: 'present' };
  const issuer = /expected Issuer to be (https:\/\/\S+?), got (https:\/\/\S+)/.exec(
    result.stderr || ''
  );
  if (issuer)
    return {
      status: 'untrusted',
      reason: 'attestation issuer mismatch: expected ' + issuer[1] + ', got ' + issuer[2],
    };
  if (/no attestations found|failed to find any attestations/i.test(result.stderr || ''))
    return { status: 'untrusted', reason: 'attestation not found' };
  return { status: 'untrusted', reason: 'attestation verification failed' };
}
export function receiptGap(receipt, tag, sourceSha, image) {
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt))
    return 'release image receipt missing or unreadable';
  const missing = [];
  const invalid = [];
  const expect = (name, value, valid) => {
    if (value === undefined || value === null || value === '') missing.push(name);
    else if (!valid) invalid.push(name);
  };
  expect('tag', receipt.tag, receipt.tag === tag);
  expect('source', receipt.source_sha, receipt.source_sha === sourceSha);
  expect('image', receipt.image, receipt.image === image);
  expect(
    'digest',
    receipt.digest,
    typeof receipt.digest === 'string' && DIGEST.test(receipt.digest)
  );
  if (!Array.isArray(receipt.platforms)) {
    (receipt.platforms === undefined || receipt.platforms === null ? missing : invalid).push(
      'platform'
    );
  } else if (
    !['linux/amd64', 'linux/arm64'].every((platform) => receipt.platforms.includes(platform))
  ) {
    invalid.push('platform');
  }
  const parts = [];
  if (missing.length) parts.push('missing ' + missing.join(', '));
  if (invalid.length) parts.push('invalid ' + invalid.join(', '));
  return parts.length ? 'release image receipt ' + parts.join('; ') : null;
}
export function digestGap(found, tagManifest) {
  if (found?.status === 'present') {
    return JSON.stringify(found.manifest) === JSON.stringify(tagManifest)
      ? { status: 'present' }
      : { status: 'mismatch', reason: 'image digest does not match the tag manifest' };
  }
  if (found?.status === 'missing') return { status: 'missing', reason: 'image digest not found' };
  if (found?.status === 'mismatch')
    return { status: 'mismatch', reason: 'image digest manifest is malformed' };
  return { status: 'untrusted', reason: 'image digest could not be read' };
}
const PUBLICATION_SURFACES = ['release', 'image-index', 'image-amd64', 'image-arm64'];
export function publicationAbsent(checks) {
  return PUBLICATION_SURFACES.every((name) => checks?.[name]?.status === 'missing');
}
export function scheduleSkipsAbsentPublication(eventName, report) {
  return (
    eventName === 'schedule' && report?.outcome === 'missing' && publicationAbsent(report.checks)
  );
}
export function probeDecision(result, eventName) {
  const checks = result?.checks || {};
  const gaps = Object.entries(checks)
    .filter(([, value]) => value?.status !== 'present')
    .map(
      ([key, value]) => key + ': ' + value.status + (value.reason ? ' (' + value.reason + ')' : '')
    );
  if (scheduleSkipsAbsentPublication(eventName, result)) {
    return {
      exitCode: 0,
      headline: 'skipped (publication absent; not a pass)',
      lines: [
        'Commander publication probe skipped: no published release or GHCR manifest for ' +
          (result.tag || 'the selected tag') +
          '. This is not a pass. Verification stays fail-closed once a release or image exists.',
        ...gaps.map((line) => 'absent: ' + line),
      ],
    };
  }
  const lines = [
    'Commander publication state: ' +
      (result?.outcome || 'untrusted') +
      ' (' +
      Object.keys(checks).length +
      ' checks)',
  ];
  if (result?.outcome !== 'ready') {
    lines.push(...gaps.map((line) => 'gap: ' + line));
    return { exitCode: 1, headline: result?.outcome || 'untrusted', lines };
  }
  return { exitCode: 0, headline: result.outcome, lines };
}
async function sha256File(file) {
  const h = createHash('sha256');
  for await (const chunk of createReadStream(file)) h.update(chunk);
  return h.digest('hex');
}
function checked(cmd, args, options) {
  const result = run(cmd, args, options);
  if (result.status !== 0) throw Error('local verification failed');
  return result.stdout;
}
async function collect() {
  const repo = process.env.GITHUB_REPOSITORY;
  const sha = process.env.GITHUB_SHA;
  const tag = selectReleaseTag(
    JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version,
    process.env.RELEASE_TAG
  );
  if (
    repo !== 'GroepOnline/chefgroep-commander' ||
    process.env.GITHUB_REF !== 'refs/heads/main' ||
    !SHAPE.test(sha || '') ||
    !VERSION.test(tag) ||
    !process.env.GH_TOKEN
  ) {
    throw Error('invalid protected main / token identity');
  }
  const image = 'ghcr.io/' + repo.toLowerCase();
  const report = {
    schema_version: 1,
    mode: 'read-only',
    repository: repo,
    main_sha: sha,
    tag,
    source_sha: null,
    image,
    checks: {},
    outcome: 'untrusted',
    run_url: process.env.GITHUB_RUN_ID
      ? 'https://github.com/' + repo + '/actions/runs/' + process.env.GITHUB_RUN_ID
      : null,
  };
  const checks = report.checks;
  const mark = (name, status, reason) => {
    checks[name] = { status, ...(reason ? { reason } : {}) };
  };
  const dir = mkdtempSync(join(tmpdir(), 'commander-probe-'));
  const dockerDir = join(dir, 'docker');
  mkdirSync(dockerDir, { mode: 0o700 });
  const dockerEnv = { ...process.env, DOCKER_CONFIG: dockerDir };
  try {
    const readiness = run('bash', ['scripts/check-release-readiness.sh']);
    mark(
      'preflight',
      readiness.status === 0 ? 'present' : 'untrusted',
      readiness.status === 0 ? null : 'main readiness contract failed'
    );
    if (checked('git', ['rev-parse', 'HEAD']).trim() !== sha) throw Error('wrong source checkout');
    const source = run('git', ['rev-parse', '--verify', 'refs/tags/' + tag + '^{commit}']);
    if (source.status !== 0) mark('tag', 'missing', 'immutable source tag not found');
    else if (!SHAPE.test(source.stdout.trim())) mark('tag', 'mismatch');
    else {
      report.source_sha = source.stdout.trim();
      const ancestor = run('git', ['merge-base', '--is-ancestor', report.source_sha, sha]);
      mark(
        'tag',
        ancestor.status === 0 ? 'present' : 'mismatch',
        ancestor.status === 0 ? null : 'tag outside main ancestry'
      );
    }
    let release = null;
    try {
      const resp = await fetch('https://api.github.com/repos/' + repo + '/releases/tags/' + tag, {
        headers: {
          Authorization: 'Bearer ' + process.env.GH_TOKEN,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'commander-publication-probe',
        },
        signal: AbortSignal.timeout(20000),
      });
      if (resp.status === 404) mark('release', 'missing', 'published release not found');
      else if (!resp.ok) mark('release', 'untrusted', 'GitHub API HTTP ' + resp.status);
      else {
        release = await resp.json();
        mark('release', release.tag_name === tag && !release.draft ? 'present' : 'mismatch');
      }
    } catch {
      mark('release', 'untrusted', 'GitHub API unavailable');
    }
    const login = run(
      'docker',
      ['login', 'ghcr.io', '-u', process.env.GITHUB_ACTOR || 'github-actions', '--password-stdin'],
      { input: process.env.GH_TOKEN, env: dockerEnv }
    );
    let index = null;
    if (login.status !== 0) {
      for (const suffix of ['', '-amd64', '-arm64'])
        mark('image' + (suffix || '-index'), 'untrusted', 'registry read authorization failed');
    } else {
      const states = {};
      for (const suffix of ['', '-amd64', '-arm64']) {
        const found = classifyManifest(
          run('docker', ['manifest', 'inspect', image + ':' + tag + suffix], { env: dockerEnv })
        );
        states[suffix] = found;
        mark('image' + (suffix || '-index'), found.status);
      }
      index = states[''].status === 'present' ? states[''].manifest : null;
      if (index && !validateIndex(index))
        mark('image-index', 'mismatch', 'incorrect multi-platform index');
      if (
        states[''].status === 'missing' &&
        (states['-amd64'].status === 'present' || states['-arm64'].status === 'present')
      ) {
        mark('image-index', 'mismatch', 'partial image publication');
      }
    }
    if (release && report.source_sha && index) {
      const required = validateAssets(release.assets, tag);
      mark(
        'assets',
        required ? 'present' : 'mismatch',
        required ? null : 'required release assets absent or duplicated'
      );
      if (required) {
        const downloaded = run('gh', [
          'release',
          'download',
          tag,
          '--repo',
          repo,
          '--dir',
          dir,
          '--pattern',
          'chefgroep-commander-*',
          '--pattern',
          'release-image.json',
        ]);
        if (downloaded.status !== 0) mark('download', 'untrusted', 'cannot read release assets');
        else {
          const files = [...required.native.map((n) => n.name), required.plugin];
          let hashesValid = true;
          for (const name of files) {
            try {
              const expected = sidecarHash(readFileSync(join(dir, name + '.sha256'), 'utf8'), name);
              if (!expected || (await sha256File(join(dir, name))) !== expected)
                hashesValid = false;
            } catch {
              hashesValid = false;
            }
          }
          mark(
            'checksums',
            hashesValid ? 'present' : 'mismatch',
            hashesValid ? null : 'artifact sha256 mismatch'
          );
          let receipt;
          try {
            receipt = JSON.parse(readFileSync(join(dir, 'release-image.json'), 'utf8'));
          } catch {
            receipt = null;
          }
          const receiptReason = receiptGap(receipt, tag, report.source_sha, image);
          mark('image-receipt', receiptReason ? 'mismatch' : 'present', receiptReason);
          if (!receiptReason) {
            const digest = digestGap(
              classifyManifest(
                run('docker', ['manifest', 'inspect', image + '@' + receipt.digest], {
                  env: dockerEnv,
                })
              ),
              index
            );
            mark('image-digest', digest.status, digest.reason);
            report.image_digest = receipt.digest;
          }
          for (const { name, target } of required.native) {
            try {
              const manifest = checked('tar', [
                '-xOzf',
                join(dir, name),
                './release-manifest.json',
              ]);
              const manifestFile = join(dir, target + '.json');
              writeFileSync(manifestFile, manifest);
              checked('node', [
                'scripts/check-release-publish-gates.mjs',
                '--tag=' + tag,
                '--commit=' + report.source_sha,
                '--main-ref=' + sha,
                '--native-target=' + target,
                '--manifest=' + manifestFile,
                '--artifact=' + join(dir, name),
                '--sha256-file=' + join(dir, name + '.sha256'),
              ]);
              mark('native-' + target, 'present');
            } catch {
              mark('native-' + target, 'mismatch', 'native release gate failed');
            }
          }
          for (const name of files) {
            const verified = run('gh', [
              'attestation',
              'verify',
              join(dir, name),
              '--repo',
              repo,
              '--signer-workflow',
              repo + '/.github/workflows/release-artifact.yml',
              '--source-ref',
              'refs/heads/main',
              '--cert-oidc-issuer',
              ATTESTATION_OIDC_ISSUER,
            ]);
            const gap = attestationGap(verified);
            mark('attestation-' + name, gap.status, gap.reason);
          }
          if (!receiptReason) {
            const verified = run(
              'gh',
              [
                'attestation',
                'verify',
                'oci://' + image + '@' + receipt.digest,
                '--repo',
                repo,
                '--signer-workflow',
                repo + '/.github/workflows/release-artifact.yml',
                '--source-ref',
                'refs/heads/main',
                '--cert-oidc-issuer',
                ATTESTATION_OIDC_ISSUER,
              ],
              { env: dockerEnv }
            );
            const gap = attestationGap(verified);
            mark('attestation-image', gap.status, gap.reason);
          }
        }
      }
    } else if (release && (!report.source_sha || !index)) {
      mark(
        'assets',
        'missing',
        'cannot establish released artifact identity before registry/source proof'
      );
    }
    report.outcome = resultStatus(Object.values(checks).map((v) => v.status));
    return report;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  if (!process.env.PROBE_OUT) throw Error('PROBE_OUT is required');
  let result;
  try {
    result = await collect();
  } catch {
    result = {
      schema_version: 1,
      mode: 'read-only',
      outcome: 'untrusted',
      checks: { execution: { status: 'untrusted', reason: 'probe failed closed' } },
    };
  }
  writeFileSync(process.env.PROBE_OUT, JSON.stringify(result, null, 2) + '\n');
  const decision = probeDecision(result, process.env.GITHUB_EVENT_NAME);
  const rows = Object.entries(result.checks)
    .map(([key, value]) => '| ' + key + ' | ' + value.status + ' | ' + (value.reason || '') + ' |')
    .join('\n');
  if (process.env.GITHUB_STEP_SUMMARY)
    writeFileSync(
      process.env.GITHUB_STEP_SUMMARY,
      '## Commander publication: ' +
        decision.headline +
        '\n\nRead-only verification; NOT CHE-199 vendor-off proof.\n\n| Check | State | Reason |\n|---|---|---|\n' +
        rows +
        '\n'
    );
  for (const line of decision.lines) console.log(line);
  if (decision.exitCode !== 0) process.exitCode = decision.exitCode;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
