import fs from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { hashBuffer, hashContent } from './hash.js';

const UNSUPPORTED_PARENT_FSYNC = new Set(['EINVAL', 'ENOTSUP', 'EPERM', 'EBADF', 'EACCES', 'EISDIR']);

export async function fsyncParentDir(dirPath) {
  try {
    // codeql-ignore[js/insecure-temporary-file] - Opening existing directory for fsync, not creating a temp file
    const fh = await fs.open(dirPath, 'r');
    try {
      await fh.sync();
      return true;
    } finally {
      await fh.close();
    }
  } catch (err) {
    if (err && UNSUPPORTED_PARENT_FSYNC.has(err.code)) return false;
    return false;
  }
}

/**
 * Private same-filesystem staging + fsync + atomic rename + parent fsync.
 *
 * `onBeforeRename(tmpPath, targetPath)` is a test seam for crash-during-write.
 * If it throws, the original target is left untouched.
 */
export async function atomicWriteFile(targetPath, data, options = {}) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data ?? '', options.encoding ?? 'utf8');
  const dir = path.dirname(targetPath);
  await fs.mkdir(dir, { recursive: true });
  const staging = await fs.mkdtemp(path.join(dir, '.commander-write-'));
  const tmp = path.join(staging, 'content');
  try {
    const fh = await fs.open(tmp, 'wx');
    try {
      await fh.writeFile(buf);
      await fh.sync();
    } finally {
      await fh.close();
    }
    if (typeof options.onBeforeRename === 'function') {
      await options.onBeforeRename(tmp, targetPath);
    }
    await fs.rename(tmp, targetPath);
  } finally {
    await fs.rm(tmp, { force: true });
    await fs.rmdir(staging);
  }
  const parentFsynced = await fsyncParentDir(dir);
  return {
    path: targetPath,
    bytes: buf.length,
    hash: hashBuffer(buf),
    parentFsynced,
  };
}

export async function readText(filePath) {
  const content = await fs.readFile(filePath, 'utf8');
  return { content, hash: hashContent(content), existed: true };
}

export async function readTextIfExists(filePath) {
  try {
    return await readText(filePath);
  } catch (err) {
    if (err && err.code === 'ENOENT') {
      return { content: '', hash: null, existed: false };
    }
    throw err;
  }
}
