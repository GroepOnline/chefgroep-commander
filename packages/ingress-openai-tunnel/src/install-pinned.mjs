#!/usr/bin/env node
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadTunnelClientLock, selectArtifact, hostPlatformArch } from './lock.mjs';

/**
 * Download the exact pinned archive from the lockfile. Never uses /latest/.
 * Operators must pass --apply; the default is a dry-run of URL + sha256.
 */
export function planPinnedInstall({ lock, platform, arch, flavor } = {}) {
  const resolved = lock || loadTunnelClientLock();
  const artifact = selectArtifact(resolved, {
    platform: platform || process.platform,
    arch: arch || process.arch,
    flavor,
  });
  if (artifact.url.includes('/latest/')) {
    throw new Error('refusing unpinned download URL');
  }
  return {
    tag: resolved.tag || resolved.release?.tag,
    version: resolved.version || resolved.release?.version,
    source_commit: resolved.release?.source_commit || null,
    host: hostPlatformArch(platform || process.platform, arch || process.arch),
    artifact,
  };
}

export function verifyBufferSha256(buffer, expected) {
  const actual = crypto.createHash('sha256').update(buffer).digest('hex');
  if (actual !== expected) {
    const err = new Error('archive checksum mismatch');
    err.code = 'CHECKSUM_MISMATCH';
    throw err;
  }
  return actual;
}

function validatedHttpsDownloadUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw Object.assign(new Error('invalid pinned download URL'), { code: 'INVALID_DOWNLOAD_URL' });
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.pathname.includes('/latest/')) {
    throw Object.assign(new Error('refusing unsafe pinned download URL'), { code: 'INVALID_DOWNLOAD_URL' });
  }
  return `${parsed.origin}${parsed.pathname}${parsed.search}`;
}

function safeArtifactName(name) {
  if (typeof name !== 'string' || path.basename(name) !== name || !/^[A-Za-z0-9._-]+$/.test(name)) {
    throw Object.assign(new Error('invalid pinned artifact filename'), { code: 'INVALID_ARTIFACT_NAME' });
  }
  return name;
}

export async function installPinned({ destDir, apply = false, fetchImpl = fetch, ...rest } = {}) {
  const plan = planPinnedInstall(rest);
  if (!apply) return { ...plan, applied: false };
  const dest = path.resolve(
    destDir || path.join(os.homedir(), '.local/share/chefgroep-commander/libexec')
  );
  fs.mkdirSync(dest, { recursive: true, mode: 0o700 });
  const artifactName = safeArtifactName(plan.artifact.name);
  const zipPath = path.join(dest, artifactName);
  const downloadUrl = validatedHttpsDownloadUrl(plan.artifact.url);
  const response = await fetchImpl(downloadUrl);
  if (!response.ok) {
    throw Object.assign(new Error(`download failed: HTTP ${response.status}`), { code: 'DOWNLOAD_FAILED' });
  }
  const buffer = Buffer.from(await response.arrayBuffer());
  verifyBufferSha256(buffer, plan.artifact.sha256);
  const tmpPath = path.join(dest, `.${artifactName}.${process.pid}.${crypto.randomBytes(6).toString('hex')}.tmp`);
  try {
    fs.writeFileSync(tmpPath, buffer, { flag: 'wx', mode: 0o600 });
    fs.renameSync(tmpPath, zipPath);
  } catch (err) {
    try {
      fs.unlinkSync(tmpPath);
    } catch {
      // Ignore temp cleanup errors.
    }
    throw err;
  }
  return { ...plan, applied: true, archive: zipPath };
}

// Node resolves import.meta.url through the installed 'current' release symlink.
// Compare physical paths so both direct and symlinked CLI invocations run.
if (process.argv[1] && fs.existsSync(process.argv[1]) &&
    fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1])) {
  const apply = process.argv.includes('--apply');
  const plan = await installPinned({ apply });
  process.stdout.write(`${JSON.stringify(plan)}\n`);
}
