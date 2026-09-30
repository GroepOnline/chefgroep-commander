import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const BANNED_HOME_DIRS = Object.freeze([
  '.claude-server-commander',
  '.desktop-commander-device',
]);

export class JobsPathError extends Error {
  constructor(message) {
    super(message);
    this.name = 'JobsPathError';
  }
}

function isPathWithin(candidate, base) {
  return candidate === base || candidate.startsWith(base + path.sep);
}

function resolveThroughExistingAncestor(dirPath) {
  const resolved = path.resolve(dirPath);
  const suffix = [];
  let cursor = resolved;

  while (true) {
    try {
      const canonical = fs.realpathSync(cursor);
      return path.resolve(canonical, ...suffix.reverse());
    } catch (error) {
      if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') {
        throw new JobsPathError(`unable to resolve job state path safely: ${resolved}`);
      }
      const parent = path.dirname(cursor);
      if (parent === cursor) {
        throw new JobsPathError(`unable to resolve job state path safely: ${resolved}`);
      }
      suffix.push(path.basename(cursor));
      cursor = parent;
    }
  }
}

export function assertIsolatedStatePath(dirPath) {
  if (!dirPath) return;
  const resolved = path.resolve(dirPath);
  const canonical = resolveThroughExistingAncestor(resolved);
  const home = os.homedir();
  for (const name of BANNED_HOME_DIRS) {
    const banned = path.resolve(home, name);
    const canonicalBanned = resolveThroughExistingAncestor(banned);
    if (isPathWithin(resolved, banned) || isPathWithin(canonical, canonicalBanned)) {
      throw new JobsPathError(
        `refusing to write job state under ${banned}; pass an isolated tmp path`,
      );
    }
  }
  return canonical;
}

export function ensureStateDir(dirPath) {
  if (!dirPath) return null;
  const safeDir = assertIsolatedStatePath(dirPath);
  fs.mkdirSync(safeDir, { recursive: true, mode: 0o700 });
  return safeDir;
}
