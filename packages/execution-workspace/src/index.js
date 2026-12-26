import path from 'node:path';
import { readTextIfExists } from '../../files/src/atomic-write.js';
import { verifyGuardedRevert } from '../../files/src/guarded-revert.js';
import { OperationNotAppliedError } from '../../execution/src/runtime.js';

export const WORKSPACE_PATCH_ACTION = 'workspace.patch';

const KNOWN_NOT_APPLIED_CODES = new Set([
  'WORKSPACE_CHANGED',
  'WORKSPACE_INVALID',
  'WORKSPACE_INVALID_PATH',
  'WORKSPACE_PATH_ESCAPE',
  'WORKSPACE_SYMLINK_FORBIDDEN',
  'WORKSPACE_MUTATION_UNAVAILABLE',
  'STALE_HASH',
  'OCCURRENCE',
  'ALLOWLIST',
  'POLICY_DENIED',
]);

function knownNotApplied(error) {
  return KNOWN_NOT_APPLIED_CODES.has(error?.code) || String(error?.code || '').startsWith('LEASE_');
}

function clone(value) {
  return value == null ? value : structuredClone(value);
}

function requiredString(value, field) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new OperationNotAppliedError(`${field} is required`);
  }
  return value.trim();
}
function ensureOperation(ctx) {
  const operation = ctx?.operation;
  if (!operation || operation.action !== WORKSPACE_PATCH_ACTION) {
    throw new Error(`unsupported execution action: ${operation?.action || 'unknown'}`);
  }
  return operation;
}

function targetFromInput(input) {
  return path.resolve(requiredString(input.root, 'root'), requiredString(input.path, 'path'));
}

function snapshotFile(snapshot, expectedTarget) {
  if (!snapshot || !Array.isArray(snapshot.files) || snapshot.files.length !== 1) {
    throw new Error('workspace.patch snapshot must contain exactly one file');
  }
  const file = snapshot.files[0];
  if (path.resolve(file.path) !== expectedTarget) {
    throw new Error('workspace.patch snapshot target does not match input_ref target');
  }
  return file;
}

function durableSnapshotId(receipt, label) {
  const value = receipt?.snapshot_id;
  if (typeof value !== 'string' || !value) throw new Error(`${label} requires snapshot_id`);
  return value;
}
export class WorkspaceExecutionAdapter {
  constructor({ transactions, inputResolver } = {}) {
    if (!transactions?.patch || !transactions?.revert) {
      throw new Error('WorkspaceExecutionAdapter requires WorkspaceTransactionEngine');
    }
    if (typeof inputResolver !== 'function') {
      throw new Error('WorkspaceExecutionAdapter requires inputResolver');
    }
    if (
      !transactions.files?.snapshots ||
      !transactions.files?.resolve ||
      !transactions.guard?.identify
    ) {
      throw new Error(
        'workspace transaction engine must expose files/snapshots and workspace guard'
      );
    }
    this.transactions = transactions;
    this.inputResolver = inputResolver;
  }

  handlers() {
    return {
      apply: { [WORKSPACE_PATCH_ACTION]: (ctx) => this.apply(ctx) },
      verify: { [WORKSPACE_PATCH_ACTION]: (ctx) => this.verify(ctx) },
      rollback: { [WORKSPACE_PATCH_ACTION]: (ctx) => this.rollback(ctx) },
      verifyRollback: { [WORKSPACE_PATCH_ACTION]: (ctx) => this.verifyRollback(ctx) },
    };
  }

  async _input(ctx, { knownNotApplied = false } = {}) {
    const operation = ensureOperation(ctx);
    const ref = requiredString(operation.input_ref, 'input_ref');
    try {
      const input = await this.inputResolver(ref, clone(operation));
      if (!input || typeof input !== 'object' || Array.isArray(input)) {
        throw new Error(`input_ref ${ref} did not resolve to an object`);
      }
      return clone(input);
    } catch (error) {
      if (knownNotApplied) {
        throw new OperationNotAppliedError(
          `input_ref ${ref} could not be resolved before mutation`,
          { code: 'INPUT_RESOLUTION_FAILED' }
        );
      }
      throw error;
    }
  }

  async _snapshotFor(input, receipt, label) {
    const snapshotId = durableSnapshotId(receipt, label);
    const snapshot = await this.transactions.files.snapshots.load(snapshotId);
    const target = targetFromInput(input);
    return { snapshotId, snapshot, target, file: snapshotFile(snapshot, target) };
  }

  async _observe(target) {
    this.transactions.files.resolve(target, 'read');
    return readTextIfExists(target);
  }
  async apply(ctx) {
    const input = await this._input(ctx, { knownNotApplied: true });
    if (input.dry_run === true) {
      throw new OperationNotAppliedError('workspace.patch execution cannot be dry_run');
    }
    try {
      const result = await this.transactions.patch(input);
      if (result?.mutation?.applied !== true) {
        throw new OperationNotAppliedError('workspace.patch produced no applied mutation');
      }
      const snapshotId = result?.mutation?.snapshot_id;
      if (typeof snapshotId !== 'string' || !snapshotId) {
        throw new Error('workspace.patch applied without durable snapshot_id');
      }
      return { snapshot_id: snapshotId };
    } catch (error) {
      if (error?.known_not_applied === true) throw error;
      if (knownNotApplied(error)) {
        throw new OperationNotAppliedError(error.message, { code: error.code });
      }
      throw error;
    }
  }

  async verify(ctx) {
    const input = await this._input(ctx);
    const { target, file } = await this._snapshotFor(input, ctx.applied_receipt, 'verification');
    const current = await this._observe(target);
    const ok = current.existed && current.hash === file.post_hash;
    return {
      ok,
      reason: ok ? null : 'workspace.patch postcondition hash mismatch',
      evidence: {
        path: input.path,
        expected_hash: file.post_hash,
        actual_hash: current.existed ? current.hash : null,
      },
    };
  }

  async rollback(ctx) {
    const input = await this._input(ctx);
    const { snapshotId, target, file } = await this._snapshotFor(
      input,
      ctx.applied_receipt,
      'rollback'
    );
    const current = await this._observe(target);
    if (!current.existed || current.hash !== file.post_hash) {
      throw new Error('rollback refused: current file diverged from applied postcondition');
    }
    const workspace = await this.transactions.guard.identify(input.root);
    const result = await this.transactions.revert({
      root: input.root,
      owner_id: input.owner_id,
      lease_id: input.lease_id,
      expected_fingerprint: workspace.fingerprint,
      expected_hash: file.post_hash,
      snapshot_id: snapshotId,
    });
    if (result?.mutation?.applied !== true) {
      throw new Error('workspace.patch rollback produced no applied mutation');
    }
    const rollbackSnapshot = result?.mutation?.snapshot_id;
    if (typeof rollbackSnapshot !== 'string' || !rollbackSnapshot) {
      throw new Error('workspace.patch rollback applied without durable snapshot_id');
    }
    return { snapshot_id: rollbackSnapshot, pre_image_ref: result.mutation.pre_image_ref };
  }

  async verifyRollback(ctx) {
    const input = await this._input(ctx);
    const applied = ctx.operation?.applied_receipt;
    const { target, file } = await this._snapshotFor(input, applied, 'rollback verification');
    const current = await this._observe(target);
    const preImageMatches =
      file.pre_hash === null ? !current.existed : current.existed && current.hash === file.pre_hash;
    const ok =
      preImageMatches &&
      (await verifyGuardedRevert(ctx.rollback_receipt?.pre_image_ref, target, file.post_hash));
    return {
      ok,
      reason: ok ? null : 'workspace.patch rollback pre-image or displaced-file hash mismatch',
      evidence: {
        path: input.path,
        expected_hash: file.pre_hash,
        actual_hash: current.existed ? current.hash : null,
      },
    };
  }
}
