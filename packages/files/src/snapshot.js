import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { newId } from '../../protocol/src/index.js';
import { SnapshotNotFoundError } from './errors.js';
import { hashBuffer, hashContent } from './hash.js';
import { assertIsolatedStatePath, ensureDirSync } from './paths.js';
import { atomicWriteFile } from './atomic-write.js';

function blobPath(root, sha256) {
  return path.join(root, 'blobs', sha256.slice(0, 2), sha256);
}

export class SnapshotStore {
  /**
   * @param {string} root isolated directory (never live Desktop Commander state)
   */
  constructor(root, { home = os.homedir() } = {}) {
    assertIsolatedStatePath(root, { home });
    this.root = path.resolve(root);
    this.metaDir = path.join(this.root, 'meta');
    this.blobDir = path.join(this.root, 'blobs');
    ensureDirSync(this.metaDir);
    ensureDirSync(this.blobDir);
  }

  async putBlob(bytes) {
    const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes ?? '', 'utf8');
    const sha256 = hashBuffer(buf);
    const dest = blobPath(this.root, sha256);
    if (!fs.existsSync(dest)) {
      ensureDirSync(path.dirname(dest));
      await atomicWriteFile(dest, buf);
    }
    return sha256;
  }

  async getBlob(sha256) {
    if (!sha256) return null;
    const dest = blobPath(this.root, sha256);
    try {
      return await fsp.readFile(dest);
    } catch (err) {
      if (err && err.code === 'ENOENT') return null;
      throw err;
    }
  }

  /**
   * Record pre-images for a mutation.
   * @param {Array<{ path: string, op: string, existed: boolean, preContent?: string, postHash?: string|null, postContent?: string }>} files
   */
  async create(files) {
    const recorded = [];
    for (const file of files) {
      let blob_id = null;
      let pre_hash = null;
      if (file.existed) {
        const bytes = Buffer.from(file.preContent ?? '', 'utf8');
        pre_hash = hashBuffer(bytes);
        blob_id = await this.putBlob(bytes);
      }
      recorded.push({
        path: file.path,
        op: file.op,
        existed: Boolean(file.existed),
        pre_hash,
        post_hash: file.postHash === undefined ? hashContent(file.postContent ?? '') : file.postHash,
        blob_id,
      });
    }
    const snapshot_id = newId('snap');
    const record = {
      snapshot_id,
      created_at: new Date().toISOString(),
      files: recorded,
    };
    const metaPath = path.join(this.metaDir, `${snapshot_id}.json`);
    await atomicWriteFile(metaPath, `${JSON.stringify(record, null, 2)}\n`);
    return record;
  }

  async load(snapshotId) {
    if (typeof snapshotId !== 'string' || !/^snap_[0-9a-f]{32}$/.test(snapshotId)) {
      throw new SnapshotNotFoundError(snapshotId);
    }
    const metaPath = path.join(this.metaDir, `${snapshotId}.json`);
    try {
      const raw = await fsp.readFile(metaPath, 'utf8');
      return JSON.parse(raw);
    } catch (err) {
      if (err && err.code === 'ENOENT') throw new SnapshotNotFoundError(snapshotId);
      throw err;
    }
  }
}
