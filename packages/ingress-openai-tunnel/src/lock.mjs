import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { IngressConfigError } from '../../ingress/src/errors.mjs';

const DEFAULT_LOCK = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../tunnel-client.lock.json',
);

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
  if (!parsed.tag || parsed.tag === 'latest' || String(parsed.tag).includes('*')) {
    throw new IngressConfigError('tunnel-client lock must pin an exact tag', 'LOCK_UNPINNED');
  }
  if (!parsed.artifacts || typeof parsed.artifacts !== 'object') {
    throw new IngressConfigError('tunnel-client lock missing artifacts', 'LOCK_INVALID');
  }
  for (const [id, artifact] of Object.entries(parsed.artifacts)) {
    if (!artifact?.sha256 || !/^[0-9a-f]{64}$/.test(artifact.sha256)) {
      throw new IngressConfigError(`artifact ${id} is missing sha256`, 'LOCK_CHECKSUM_MISSING');
    }
    if (!artifact.url || artifact.url.includes('/latest/')) {
      throw new IngressConfigError(`artifact ${id} must use a pinned download URL`, 'LOCK_UNPINNED');
    }
    if (!String(artifact.url).includes(`/${parsed.tag}/`)) {
      throw new IngressConfigError(`artifact ${id} URL does not match pin ${parsed.tag}`, 'LOCK_UNPINNED');
    }
  }
  return { ...parsed, path: resolved };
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

export function selectArtifact(lock, { platform, arch, flavor = lock.preferred_flavor || 'runtime' } = {}) {
  const host = hostPlatformArch(platform, arch);
  const id = `${flavor}-${host.platform}-${host.arch}`;
  const artifact = lock.artifacts?.[id];
  if (!artifact) {
    throw new IngressConfigError(`no pinned ${flavor} artifact for ${host.platform}-${host.arch}`, 'ARCH_UNSUPPORTED');
  }
  return { ...artifact, id, host };
}
