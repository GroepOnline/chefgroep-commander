import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { StaleHashError } from './errors.js';
import { hashBuffer, hashContent } from './hash.js';
import { guardedRevert } from './guarded-revert.js';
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

  /** Share snapshot storage, but never mutate another request's policy. */
  withPolicy(policy) {
    const scoped = new FileEngine({
      allowedDirectories: this.allowedDirectories, snapshotDir: this.snapshots.root,
      cwd: this.cwd, home: this.home, policy,
    });
    scoped.snapshots = this.snapshots;
    return scoped;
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
   * An explicit empty array reverts nothing — never widen it to a full revert.
   * Applied revert is itself a mutation and returns a new snapshot_id.
   */
  async revert(snapshotId, options = {}) {
    const snap = await this.snapshots.load(snapshotId);
    const wanted = Array.isArray(options.paths)
      ? new Set(options.paths.map((p) => resolvePath(p, { cwd: this.cwd, home: this.home })))
      : null;
    const files = snap.files.filter((f) => !wanted || wanted.has(path.resolve(f.path)));
    const guarded = options.expectedHashes && typeof options.expectedHashes === 'object';
    if (
      guarded &&
      (files.length !== 1 ||
        !Object.prototype.hasOwnProperty.call(options.expectedHashes, path.resolve(files[0].path)))
    ) {
      throw new Error('guarded revert requires exactly one file with an expected hash');
    }
    const mutations = [];
    for (const file of files) {
      mutations.push(await this.#revertFile(file, snapshotId, options, guarded));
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

  async #revertFile(file, snapshotId, options, guarded) {
    assertAllowed(file.path, this.allowedDirectories, {
      allowRoot: this.policy.worldOpen('write'),
    });
    this.policy.assertFs('write', file.path);
    const current = await readTextIfExists(file.path);
    this.#assertRevertHash(file.path, current, options.expectedHashes);
    if (guarded && options.dryRun !== true) {
      return this.#guardedRevertFile(file, snapshotId, current, options.expectedHashes);
    }
    if (file.existed) {
      const blob = await this.snapshots.getBlob(file.blob_id);
      const next = blob ? blob.toString('utf8') : '';
      return this.#commit(file.path, current, next, {
        op: 'restore',
        dryRun: options.dryRun === true,
      });
    }
    return this.#revertCreation(file, current, options.dryRun === true);
  }

  async #guardedRevertFile(file, snapshotId, current, expectedHashes) {
    const next = file.existed ? await this.snapshots.getBlob(file.blob_id) : null;
    if (
      file.existed &&
      (!next || hashBuffer(next) !== file.pre_hash || file.blob_id !== file.pre_hash)
    ) {
      throw new Error('guarded revert requires an intact pre-image blob');
    }
    const op = file.existed ? 'restore' : 'delete';
    const record = await this.snapshots.create([
      {
        path: file.path,
        op,
        existed: current.existed,
        preContent: current.content,
        postHash: next === null ? null : hashBuffer(next),
        postContent: next === null ? '' : next.toString('utf8'),
      },
    ]);
    const recovery = await guardedRevert({
      target: file.path,
      expectedHash: expectedHashes[path.resolve(file.path)],
      next,
      snapshotId,
      snapshotRoot: this.snapshots.root,
    });
    const hash = next === null ? null : hashBuffer(next);
    const diffResult =
      next === null ? {} : textDiff(file.path, current.content, next.toString('utf8'));
    return {
      path: file.path,
      op,
      hash,
      previousHash: current.hash,
      snapshot_id: record.snapshot_id,
      files_changed: [{ path: file.path, op, ...(next === null ? {} : { hash }) }],
      applied: true,
      dryRun: false,
      ...diffResult,
      ...recovery,
    };
  }

  async #revertCreation(file, current, dryRun) {
    if (dryRun) {
      const { diff } = textDiff(file.path, current.content, '');
      return {
        path: file.path,
        op: 'delete',
        hash: null,
        previousHash: current.hash,
        snapshot_id: null,
        files_changed: [{ path: file.path, op: 'delete' }],
        diff,
        applied: false,
        dryRun: true,
      };
    }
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
    return {
      path: file.path,
      op: 'delete',
      hash: null,
      previousHash: current.hash,
      snapshot_id: record.snapshot_id,
      files_changed: [{ path: file.path, op: 'delete' }],
      applied: true,
      dryRun: false,
    };
  }

  #assertRevertHash(abs, current, expectedHashes) {
    if (!expectedHashes || typeof expectedHashes !== 'object') return;
    const key = path.resolve(abs);
    if (!Object.prototype.hasOwnProperty.call(expectedHashes, key)) return;
    const expected = expectedHashes[key];
    const actual = current.existed ? current.hash : null;
    if (actual !== expected) throw new StaleHashError(abs, expected, actual);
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
