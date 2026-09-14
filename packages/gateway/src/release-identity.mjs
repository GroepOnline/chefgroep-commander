import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

function readRegular(file, limit) {
  const fd = fs.openSync(
    file,
    fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
  );
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > limit) throw new Error('invalid release file');
    const chunks = [];
    let total = 0;
    for (;;) {
      const chunk = Buffer.alloc(Math.min(64 * 1024, limit + 1 - total));
      const count = fs.readSync(fd, chunk, 0, chunk.length, null);
      if (!count) return Buffer.concat(chunks, total);
      total += count;
      if (total > limit) throw new Error('release file too large');
      chunks.push(chunk.subarray(0, count));
    }
  } finally {
    fs.closeSync(fd);
  }
}

// Bind health to the code loaded at startup, never to a subsequently moved current symlink.
// Development checkouts and unverified binaries provide no release/promotion evidence.
export function readGatewayReleaseIdentity(moduleUrl, nativeBinary) {
  try {
    const modulePath = fileURLToPath(moduleUrl);
    const root = path.resolve(path.dirname(modulePath), '../../..');
    if (fs.realpathSync(modulePath) !== modulePath || !nativeBinary) return null;
    const manifest = JSON.parse(readRegular(path.join(root, 'release-manifest.json'), 64 * 1024));
    if (
      manifest.product !== 'chefgroep-commander' ||
      manifest.schema_version !== 2 ||
      !/^[0-9a-f]{40}$/.test(manifest.git_sha || '') ||
      path.basename(root) !== manifest.git_sha ||
      !/^\d+\.\d+\.\d+$/.test(manifest.version || '') ||
      manifest.commanderd_path !== 'bin/commanderd' ||
      !/^[0-9a-f]{64}$/.test(manifest.commanderd_sha256 || '')
    )
      return null;
    const binary = path.join(root, 'bin/commanderd');
    if (fs.realpathSync(nativeBinary) !== binary) return null;
    const digest = createHash('sha256')
      .update(readRegular(binary, 64 * 1024 * 1024))
      .digest('hex');
    if (digest !== manifest.commanderd_sha256) return null;
    return Object.freeze({
      source_sha: manifest.git_sha,
      version: manifest.version,
      commanderd_sha256: digest,
    });
  } catch {
    return null;
  }
}
