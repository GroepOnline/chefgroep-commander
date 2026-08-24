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

export function assertIsolatedStatePath(dirPath) {
  if (!dirPath) return;
  const resolved = path.resolve(dirPath);
  const home = os.homedir();
  for (const name of BANNED_HOME_DIRS) {
    const banned = path.join(home, name);
    if (resolved === banned || resolved.startsWith(banned + path.sep)) {
      throw new JobsPathError(
        `refusing to write job state under ${banned}; pass an isolated tmp path`,
      );
    }
  }
}

export function ensureStateDir(dirPath) {
  if (!dirPath) return null;
  assertIsolatedStatePath(dirPath);
  fs.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  return path.resolve(dirPath);
}
