import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { StaleHashError } from './errors.js';
import { hashContent } from './hash.js';
import { assertAllowed, assertIsolatedStatePath, resolvePath } from './paths.js';
import { atomicWriteFile, readTextIfExists } from './atomic-write.js';
import { applyExactReplace } from './edit.js';
import { textDiff } from './diff.js';
import { SnapshotStore } from './snapshot.js';
import { Policy } from '../../policy/src/index.js';

function mapWriteOp(mode, existed) {
  if (mode === 'append') return 'append';
  return existed ? 'write' : 'create';
}

export class FileEngine {
  /**
   * @param {{
   *   allowedDirectories?: string[],
   *   snapshotDir: string,
   *   cwd?: string,
   *   home?: string,
   *   policy?: import('../../policy/src/index.js').Policy,
   * }} opts
   */
  constructor(opts) {
    if (!opts || !opts.snapshotDir) {
      throw new Error(
        'FileEngine requires snapshotDir (isolated tmp; never live Desktop Commander state)'
      );
    }
    this.home = opts.home ?? os.homedir();
    assertIsolatedStatePath(opts.snapshotDir, { home: this.home });
    this.allowedDirectories = Array.isArray(opts.allowedDirectories) ? opts.allowedDirectories : [];
    this.cwd = opts.cwd ?? process.cwd();
    this.snapshots = new SnapshotStore(opts.snapshotDir, { home: this.home });
    this.policy =
      opts.policy ??
      Policy.sandboxed({
        principal: { id: 'files', kind: 'local' },
        allowedDirectories: this.allowedDirectories,
      });
  }

  setAllowedDirectories(dirs) {
    this.allowedDirectories = Array.isArray(dirs) ? dirs : [];
    this.policy = this.policy.withAllowedDirectories(this.allowedDirectories);
  }

  resolve(filePath, action = 'write') {
    const abs = resolvePath(filePath, { cwd: this.cwd, home: this.home });
    assertAllowed(abs, this.allowedDirectories, { allowRoot: this.policy.worldOpen(action) });
    this.policy.assertFs(action, abs);
    return abs;
  }

  async write(filePath, content, options = {}) {
    const abs = this.resolve(filePath);
    const mode = options.mode === 'append' ? 'append' : 'rewrite';
    const current = await readTextIfExists(abs);
    this.#assertExpectedHash(abs, current, options.expectedHash);
    const next = mode === 'append' ? `${current.content}${content}` : String(content ?? '');
    return this.#commit(abs, current, next, {
      op: mapWriteOp(mode, current.existed),
      dryRun: options.dryRun === true,
      onBeforeRename: options.onBeforeRename,
    });
  }

  async edit(filePath, options = {}) {
    const abs = this.resolve(filePath);
    const current = await readTextIfExists(abs);
    if (!current.existed) {
      const err = new Error(`Cannot edit missing file: ${abs}`);
      err.code = 'ENOENT';
      throw err;
    }
    this.#assertExpectedHash(abs, current, options.expectedHash);
    const { next, count } = applyExactReplace(
      current.content,
      options.oldString,
      options.newString,
      options.expectedCount ?? 1
    );
    const result = await this.#commit(abs, current, next, {
      op: 'edit',
      dryRun: options.dryRun === true,
      onBeforeRename: options.onBeforeRename,
    });
    result.replacements = count;
    return result;
  }

  /**
   * Restore pre-images. `paths` limits the revert (selective); omit for full.
   * Applied revert is itself a mutation and returns a new snapshot_id.
   */
  async revert(snapshotId, options = {}) {
    const snap = await this.snapshots.load(snapshotId);
    const wanted =
      Array.isArray(options.paths) && options.paths.length > 0
        ? new Set(options.paths.map((p) => resolvePath(p, { cwd: this.cwd, home: this.home })))
        : null;
    const files = snap.files.filter((f) => !wanted || wanted.has(path.resolve(f.path)));
    const mutations = [];
    for (const file of files) {
      assertAllowed(file.path, this.allowedDirectories, {
        allowRoot: this.policy.worldOpen('write'),
      });
      this.policy.assertFs('write', file.path);
      const current = await readTextIfExists(file.path);
      const expectedHashes =
        options.expectedHashes && typeof options.expectedHashes === 'object'
          ? options.expectedHashes
          : null;
      const expectedKey = path.resolve(file.path);
      if (expectedHashes && Object.prototype.hasOwnProperty.call(expectedHashes, expectedKey)) {
        const expected = expectedHashes[expectedKey];
        const actual = current.existed ? current.hash : null;
        if (actual !== expected) throw new StaleHashError(file.path, expected, actual);
      }
      if (file.existed) {
        const blob = await this.snapshots.getBlob(file.blob_id);
        const next = blob ? blob.toString('utf8') : '';
        mutations.push(
          await this.#commit(file.path, current, next, {
            op: 'restore',
            dryRun: options.dryRun === true,
          })
        );
      } else if (options.dryRun === true) {
        const { diff } = textDiff(file.path, current.content, '');
        mutations.push({
          path: file.path,
          op: 'delete',
          hash: null,
          previousHash: current.hash,
          snapshot_id: null,
          files_changed: [{ path: file.path, op: 'delete' }],
          diff,
          applied: false,
          dryRun: true,
        });
      } else {
        const record = await this.snapshots.create([
          {
            path: file.path,
            op: 'delete',
            existed: current.existed,
            preContent: current.existed ? current.content : '',
            postHash: null,
            postContent: '',
          },
        ]);
        if (current.existed) await fsp.unlink(file.path);
        mutations.push({
          path: file.path,
          op: 'delete',
          hash: null,
          previousHash: current.hash,
          snapshot_id: record.snapshot_id,
          files_changed: [{ path: file.path, op: 'delete' }],
          applied: true,
          dryRun: false,
        });
      }
    }
    if (mutations.length === 1) return mutations[0];
    return {
      snapshot_id: mutations.find((m) => m.snapshot_id)?.snapshot_id ?? null,
      files_changed: mutations.flatMap((m) => m.files_changed ?? []),
      applied: options.dryRun !== true,
      dryRun: options.dryRun === true,
      mutations,
    };
  }

  #assertExpectedHash(abs, current, expectedHash) {
    if (expectedHash == null || expectedHash === '') return;
    const actual = current.existed ? current.hash : null;
    if (actual !== expectedHash) {
      throw new StaleHashError(abs, expectedHash, actual);
    }
  }

  async #commit(abs, current, next, { op, dryRun, onBeforeRename }) {
    const { diff, changed } = textDiff(abs, current.content, next);
    const hash = hashContent(next);
    const files_changed = [{ path: abs, op, hash }];
    if (dryRun) {
      return {
        path: abs,
        op,
        hash,
        previousHash: current.hash,
        snapshot_id: null,
        files_changed,
        diff,
        applied: false,
        dryRun: true,
        changed,
      };
    }
    const record = await this.snapshots.create([
      {
        path: abs,
        op,
        existed: current.existed,
        preContent: current.existed ? current.content : '',
        postHash: hash,
        postContent: next,
      },
    ]);
    await atomicWriteFile(abs, next, { onBeforeRename });
    return {
      path: abs,
      op,
      hash,
      previousHash: current.hash,
      snapshot_id: record.snapshot_id,
      files_changed,
      diff,
      applied: true,
      dryRun: false,
      changed,
    };
  }
}
