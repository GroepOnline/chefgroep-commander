import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { IngressConfigError } from '../../ingress/src/errors.mjs';

export const LOCK_SCHEMA = 'chefgroep-commander.openai-tunnel-client.lock/v1';
export const FLEET_FLAVOR = 'tunnel-client-runtime';
export const FLEET_TRIPLES = Object.freeze(['linux-amd64', 'linux-arm64']);
export const PINNED_TAG = 'v0.0.13';
export const PINNED_SOURCE_COMMIT = '4b5267f823be0b046bb883aacb51603cfde3a0ea';

const SHA256 = /^[0-9a-f]{64}$/;
const GIT_SHA = /^[0-9a-f]{40}$/;

export const DEFAULT_LOCK = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../third_party/openai-tunnel-client.lock.json',
);

const REJECTED_FLAVORS = new Set([
  'full',
  'tunnel-client',
  'tunnel-client-runtime-cloudflared',
  'runtime-cloudflared',
]);

export function normalizeFlavor(flavor) {
  if (flavor == null || flavor === '') return FLEET_FLAVOR;
  if (flavor === 'runtime' || flavor === FLEET_FLAVOR) return FLEET_FLAVOR;
  if (REJECTED_FLAVORS.has(flavor)) {
    throw new IngressConfigError(
      `flavor ${flavor} is rejected for fleet pin; use ${FLEET_FLAVOR}`,
      'FLAVOR_REJECTED',
    );
  }
  throw new IngressConfigError(`unknown tunnel-client flavor: ${flavor}`, 'FLAVOR_REJECTED');
}

function assertPinnedUrl(url, tag, label) {
  if (!url || typeof url !== 'string') {
    throw new IngressConfigError(`${label} is missing a download URL`, 'LOCK_UNPINNED');
  }
  if (url.includes('/latest/') || url.endsWith('/latest')) {
    throw new IngressConfigError(`${label} must use a pinned download URL`, 'LOCK_UNPINNED');
  }
  if (!url.includes(`/${tag}/`)) {
    throw new IngressConfigError(`${label} URL does not match pin ${tag}`, 'LOCK_UNPINNED');
  }
}

function normalizeLock(parsed, resolved) {
  const release = parsed.release;
  const fleet = parsed.fleet;
  const artifacts = parsed.artifacts;
  if (parsed.schema !== LOCK_SCHEMA) {
    throw new IngressConfigError('tunnel-client lock schema is invalid', 'LOCK_INVALID');
  }
  if (!release || typeof release !== 'object') {
    throw new IngressConfigError('tunnel-client lock missing release', 'LOCK_INVALID');
  }
  if (!release.tag || release.tag === 'latest' || String(release.tag).includes('*')) {
    throw new IngressConfigError('tunnel-client lock must pin an exact tag', 'LOCK_UNPINNED');
  }
  if (!release.version || release.version === 'latest') {
    throw new IngressConfigError('tunnel-client lock must pin an exact version', 'LOCK_UNPINNED');
  }
  if (release.prerelease) {
    throw new IngressConfigError('tunnel-client lock must not pin a prerelease', 'LOCK_UNPINNED');
  }
  if (!GIT_SHA.test(String(release.source_commit || ''))) {
    throw new IngressConfigError('tunnel-client lock must pin a source commit', 'LOCK_UNPINNED');
  }
  if (release.tag !== PINNED_TAG || release.version !== PINNED_TAG.slice(1)) {
    throw new IngressConfigError(
      `tunnel-client lock must pin ${PINNED_TAG}, not ${release.tag}`,
      'LOCK_UNPINNED',
    );
  }
  if (release.source_commit !== PINNED_SOURCE_COMMIT) {
    throw new IngressConfigError('tunnel-client lock source commit does not match pin', 'LOCK_UNPINNED');
  }
  if (!fleet || typeof fleet !== 'object') {
    throw new IngressConfigError('tunnel-client lock missing fleet policy', 'LOCK_INVALID');
  }
  if (fleet.chosen_flavor !== FLEET_FLAVOR) {
    throw new IngressConfigError(`fleet flavor must be ${FLEET_FLAVOR}`, 'FLAVOR_REJECTED');
  }
  if (!artifacts || typeof artifacts !== 'object') {
    throw new IngressConfigError('tunnel-client lock missing artifacts', 'LOCK_INVALID');
  }
  const fleetRuntime = artifacts.fleet_runtime;
  if (!Array.isArray(fleetRuntime) || fleetRuntime.length === 0) {
    throw new IngressConfigError('tunnel-client lock missing fleet_runtime artifacts', 'LOCK_INVALID');
  }
  const triples = fleetRuntime.map((art) => art.triple).sort();
  if (JSON.stringify(triples) !== JSON.stringify([...FLEET_TRIPLES].sort())) {
    throw new IngressConfigError(
      `fleet_runtime triples ${triples.join(',')} != ${FLEET_TRIPLES.join(',')}`,
      'ARCH_UNSUPPORTED',
    );
  }
  for (const art of fleetRuntime) {
    if (!art?.sha256 || !SHA256.test(art.sha256)) {
      throw new IngressConfigError(`artifact ${art?.name || art?.triple} is missing sha256`, 'LOCK_CHECKSUM_MISSING');
    }
    if (art.flavor !== FLEET_FLAVOR) {
      throw new IngressConfigError(`fleet artifact ${art.name} is not ${FLEET_FLAVOR}`, 'FLAVOR_REJECTED');
    }
    if (art.os !== 'linux' || !['amd64', 'arm64'].includes(art.arch) || art.fleet_required !== true) {
      throw new IngressConfigError(`artifact ${art.name} is not a fleet linux pin`, 'ARCH_UNSUPPORTED');
    }
    assertPinnedUrl(art.url, release.tag, art.name);
  }
  const sumsPath = path.join(path.dirname(resolved), 'openai-tunnel-client.SHA256SUMS.txt');
  if (fs.existsSync(sumsPath)) {
    const sums = fs.readFileSync(sumsPath, 'utf8');
    for (const art of fleetRuntime) {
      if (!sums.includes(`${art.sha256}  ${art.name}`)) {
        throw new IngressConfigError(
          `SHA256SUMS.txt does not contain ${art.name}`,
          'LOCK_CHECKSUM_MISSING',
        );
      }
    }
  }
  const manifest = artifacts.checksum_manifest;
  if (manifest) {
    if (!SHA256.test(String(manifest.sha256 || ''))) {
      throw new IngressConfigError('checksum manifest is missing sha256', 'LOCK_CHECKSUM_MISSING');
    }
    assertPinnedUrl(manifest.url, release.tag, 'SHA256SUMS.txt');
  }
  return {
    ...parsed,
    path: resolved,
    tag: release.tag,
    version: release.version,
    preferred_flavor: fleet.chosen_flavor,
  };
}

export function loadTunnelClientLock(lockPath = DEFAULT_LOCK) {
  const resolved = path.resolve(lockPath || DEFAULT_LOCK);
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(resolved, 'utf8'));
  } catch (err) {
    throw new IngressConfigError(`tunnel-client lock unreadable: ${err.message}`, 'LOCK_UNREADABLE');
  }
  if (!parsed || typeof parsed !== 'object') {
    throw new IngressConfigError('tunnel-client lock is invalid', 'LOCK_INVALID');
  }
  return normalizeLock(parsed, resolved);
}

export function hostPlatformArch(platform = process.platform, arch = process.arch) {
  const os =
    platform === 'linux' ? 'linux' : platform === 'darwin' ? 'darwin' : platform === 'win32' ? 'windows' : null;
  const cpu = arch === 'x64' || arch === 'amd64' ? 'amd64' : arch === 'arm64' ? 'arm64' : null;
  if (!os || !cpu) {
    throw new IngressConfigError(`unsupported platform/arch: ${platform}/${arch}`, 'ARCH_UNSUPPORTED');
  }
  return { platform: os, arch: cpu, id: `${os}-${cpu}` };
}

export function selectArtifact(lock, { platform, arch, flavor } = {}) {
  const host = hostPlatformArch(platform, arch);
  const chosen = normalizeFlavor(flavor ?? lock.preferred_flavor ?? lock.fleet?.chosen_flavor);
  if (!FLEET_TRIPLES.includes(host.id)) {
    throw new IngressConfigError(
      `no pinned ${chosen} artifact for ${host.platform}-${host.arch}`,
      'ARCH_UNSUPPORTED',
    );
  }
  const artifact = (lock.artifacts?.fleet_runtime || []).find(
    (item) => item.os === host.platform && item.arch === host.arch && item.flavor === chosen,
  );
  if (!artifact) {
    throw new IngressConfigError(
      `no pinned ${chosen} artifact for ${host.platform}-${host.arch}`,
      'ARCH_UNSUPPORTED',
    );
  }
  return { ...artifact, id: `${chosen}-${host.platform}-${host.arch}`, host };
}
