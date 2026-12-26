import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { ExecutionLedger, ExecutionRuntime } from '../../packages/execution/src/index.js';
import { WorkspaceExecutionAdapter } from '../../packages/execution-workspace/src/index.js';
import {
  FileEngine,
  WorkspaceGuard,
  WorkspaceTransactionEngine,
} from '../../packages/files/src/index.js';
import { LeaseRegistry } from '../../packages/jobs/src/index.js';
import { Policy } from '../../packages/policy/src/index.js';

function git(root, ...args) {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
}

function operation(inputRef = 'input:patch') {
  return {
    operation_id: 'patch',
    action: 'workspace.patch',
    input_ref: inputRef,
    side_effect: { class: 'reversible' },
    rollback: { mode: 'pre_image' },
  };
}
async function setup() {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-execution-workspace-'));
  const root = path.join(parent, 'repo');
  const snapshots = path.join(parent, 'snapshots');
  const executions = path.join(parent, 'executions');
  await fs.mkdir(root);
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 'test@example.invalid');
  git(root, 'config', 'user.name', 'Commander Test');
  await fs.writeFile(path.join(root, 'tracked.txt'), 'alpha\nbeta\n');
  git(root, 'add', '.');
  git(root, 'commit', '-qm', 'initial');

  const policy = Policy.sandboxed({ allowedDirectories: [root] });
  const fileEngine = new FileEngine({
    allowedDirectories: [root],
    snapshotDir: snapshots,
    cwd: root,
    policy,
  });
  const guard = new WorkspaceGuard({ leases: new LeaseRegistry({ defaultTtlMs: 60_000 }) });
  const transactions = new WorkspaceTransactionEngine({ fileEngine, workspaceGuard: guard });
  const claim = await guard.claim({ root, owner_id: 'agent:a' });
  const inputs = new Map();
  const inputResolver = async (ref) => structuredClone(inputs.get(ref));
  const adapter = new WorkspaceExecutionAdapter({ transactions, inputResolver });
  const ledger = new ExecutionLedger({ persistDir: executions });
  return { parent, root, transactions, claim, inputs, adapter, ledger };
}
function patchInput(ctx, extra = {}) {
  return {
    root: ctx.root,
    owner_id: 'agent:a',
    lease_id: ctx.claim.lease.lease_id,
    expected_fingerprint: ctx.claim.workspace.fingerprint,
    path: 'tracked.txt',
    old_string: 'beta',
    new_string: 'gamma',
    expected_count: 1,
    ...extra,
  };
}

async function runPatch(ctx, handlers = ctx.adapter.handlers()) {
  return new ExecutionRuntime({
    plan: { execution_id: 'exec-workspace', operations: [operation()] },
    ledger: ctx.ledger,
    handlers,
  }).run();
}

test('workspace.patch executes and verifies from durable snapshot metadata', async () => {
  const ctx = await setup();
  try {
    ctx.inputs.set('input:patch', patchInput(ctx));
    const result = await runPatch(ctx);
    assert.equal(result.status, 'verified');
    assert.equal(await fs.readFile(path.join(ctx.root, 'tracked.txt'), 'utf8'), 'alpha\ngamma\n');
    const record = result.operations[0];
    assert.equal(record.state, 'verified');
    assert.deepEqual(Object.keys(record.applied_receipt), ['snapshot_id']);
    assert.match(record.applied_receipt.snapshot_id, /^snap_[0-9a-f]{32}$/);

    const persisted = await fs.readFile(ctx.ledger.fileFor('exec-workspace'), 'utf8');
    assert.equal(persisted.includes('old_string'), false);
    assert.equal(persisted.includes('new_string'), false);
    assert.equal(persisted.includes('beta'), false);
    assert.equal(persisted.includes('gamma'), false);
  } finally {
    await fs.rm(ctx.parent, { recursive: true, force: true });
  }
});

test('verification failure restores the pre-image through the existing workspace transaction engine', async () => {
  const ctx = await setup();
  try {
    ctx.inputs.set('input:patch', patchInput(ctx));
    const handlers = ctx.adapter.handlers();
    handlers.verify['workspace.patch'] = async () => ({
      ok: false,
      reason: 'forced contract failure',
    });
    const result = await runPatch(ctx, handlers);
    assert.equal(result.status, 'recovered');
    assert.equal(result.operations[0].state, 'rollback_verified');
    assert.equal(await fs.readFile(path.join(ctx.root, 'tracked.txt'), 'utf8'), 'alpha\nbeta\n');
    const persisted = JSON.parse(await fs.readFile(ctx.ledger.fileFor('exec-workspace'), 'utf8'));
    assert.ok(
      JSON.stringify(persisted).includes(result.operations[0].rollback_receipt.pre_image_ref)
    );
    const intent = JSON.parse(
      await fs.readFile(result.operations[0].rollback_receipt.pre_image_ref, 'utf8')
    );
    assert.equal(await fs.readFile(intent.displaced, 'utf8'), 'alpha\ngamma\n');
  } finally {
    await fs.rm(ctx.parent, { recursive: true, force: true });
  }
});

test('rollback refuses to overwrite concurrent drift after the applied snapshot', async () => {
  const ctx = await setup();
  try {
    ctx.inputs.set('input:patch', patchInput(ctx));
    const handlers = ctx.adapter.handlers();
    handlers.verify['workspace.patch'] = async () => {
      await fs.writeFile(path.join(ctx.root, 'tracked.txt'), 'external\n');
      return { ok: false, reason: 'forced failure after external drift' };
    };
    const result = await runPatch(ctx, handlers);

    assert.equal(result.status, 'recovery_failed');
    assert.equal(result.operations[0].state, 'rollback_failed');
    assert.match(result.halt_reason, /^rollback_failed:patch/);
    assert.equal(await fs.readFile(path.join(ctx.root, 'tracked.txt'), 'utf8'), 'external\n');
  } finally {
    await fs.rm(ctx.parent, { recursive: true, force: true });
  }
});
test('stale expected hash is classified as known-not-applied and leaves the file unchanged', async () => {
  const ctx = await setup();
  try {
    ctx.inputs.set('input:patch', patchInput(ctx, { expected_hash: '0'.repeat(64) }));
    const result = await runPatch(ctx);

    assert.equal(result.status, 'failed');
    assert.equal(result.operations[0].state, 'apply_failed');
    assert.equal(result.operations[0].apply_failure.known_not_applied, true);
    assert.equal(result.operations[0].apply_failure.evidence.code, 'STALE_HASH');
    assert.equal(await fs.readFile(path.join(ctx.root, 'tracked.txt'), 'utf8'), 'alpha\nbeta\n');
  } finally {
    await fs.rm(ctx.parent, { recursive: true, force: true });
  }
});
test('rollback expected_hash catches drift introduced after adapter precheck', async () => {
  const ctx = await setup();
  try {
    ctx.inputs.set('input:patch', patchInput(ctx));
    const handlers = ctx.adapter.handlers();
    handlers.verify['workspace.patch'] = async () => ({ ok: false, reason: 'force recovery' });
    const originalRevert = ctx.transactions.revert.bind(ctx.transactions);
    ctx.transactions.revert = async (input) => {
      await fs.writeFile(path.join(ctx.root, 'tracked.txt'), 'late-race\n');
      return originalRevert(input);
    };

    const result = await runPatch(ctx, handlers);
    assert.equal(result.status, 'recovery_failed');
    assert.equal(result.operations[0].state, 'rollback_failed');
    assert.equal(await fs.readFile(path.join(ctx.root, 'tracked.txt'), 'utf8'), 'late-race\n');
  } finally {
    await fs.rm(ctx.parent, { recursive: true, force: true });
  }
});

test('rollback refuses getBlob drift before rollback verification can mask the conflict', async () => {
  const ctx = await setup();
  try {
    ctx.inputs.set('input:patch', patchInput(ctx));
    const handlers = ctx.adapter.handlers();
    handlers.verify['workspace.patch'] = async () => ({ ok: false, reason: 'force recovery' });
    handlers.verifyRollback['workspace.patch'] = async () =>
      assert.fail('must not verify a conflict');
    const snapshots = ctx.transactions.files.snapshots;
    const getBlob = snapshots.getBlob.bind(snapshots);
    snapshots.getBlob = async (...args) => {
      await fs.writeFile(path.join(ctx.root, 'tracked.txt'), 'getBlob-race');
      return getBlob(...args);
    };
    const result = await runPatch(ctx, handlers);
    assert.equal(result.operations[0].state, 'rollback_failed');
    assert.equal(await fs.readFile(path.join(ctx.root, 'tracked.txt'), 'utf8'), 'getBlob-race');
    const evidence = result.operations[0].rollback_failure.evidence;
    assert.equal(evidence.code, 'STALE_HASH');
    const intent = JSON.parse(await fs.readFile(evidence.pre_image_ref, 'utf8'));
    assert.equal(await fs.readFile(intent.displaced, 'utf8'), 'getBlob-race');
    const persisted = await fs.readFile(ctx.ledger.fileFor('exec-workspace'), 'utf8');
    assert.ok(persisted.includes(evidence.pre_image_ref));
    assert.equal(persisted.includes('getBlob-race'), false);
  } finally {
    await fs.rm(ctx.parent, { recursive: true, force: true });
  }
});

test('rollback verification detects late fd writes to the retained displaced inode', async () => {
  const ctx = await setup();
  let writer;
  try {
    ctx.inputs.set('input:patch', patchInput(ctx));
    const handlers = ctx.adapter.handlers();
    handlers.verify['workspace.patch'] = async () => {
      writer = await fs.open(path.join(ctx.root, 'tracked.txt'), 'r+');
      return { ok: false, reason: 'force recovery' };
    };
    const verify = handlers.verifyRollback['workspace.patch'];
    handlers.verifyRollback['workspace.patch'] = async (context) => {
      await writer.writeFile('late-fd-change');
      return verify(context);
    };
    const result = await runPatch(ctx, handlers);
    assert.equal(result.operations[0].state, 'rollback_verify_failed');
    const intent = JSON.parse(
      await fs.readFile(result.operations[0].rollback_receipt.pre_image_ref, 'utf8')
    );
    assert.equal(await fs.readFile(intent.displaced, 'utf8'), 'late-fd-change');
    assert.equal(await fs.readFile(path.join(ctx.root, 'tracked.txt'), 'utf8'), 'alpha\nbeta\n');
  } finally {
    await writer?.close();
    await fs.rm(ctx.parent, { recursive: true, force: true });
  }
});
