import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import {
  FileEngine,
  SnapshotNotFoundError,
  StaleHashError,
  WorkspaceChangedError,
  WorkspaceGuard,
  WorkspaceTransactionEngine,
} from '../../packages/files/src/index.js';
import { LeaseRegistry } from '../../packages/jobs/src/index.js';
import { Policy } from '../../packages/policy/src/index.js';

function git(root, ...args) {
  const r = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
}

async function setup() {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-workspace-tx-'));
  const root = path.join(parent, 'repo');
  const snapshots = path.join(parent, 'snapshots');
  await fs.mkdir(root);
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 'test@example.invalid');
  git(root, 'config', 'user.name', 'Commander Test');
  await fs.writeFile(path.join(root, 'tracked.txt'), 'alpha\nbeta\n');
  await fs.writeFile(path.join(root, 'other.txt'), 'alpha-other\n');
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
  const tx = new WorkspaceTransactionEngine({ fileEngine, workspaceGuard: guard });
  return { parent, root, fileEngine, guard, tx };
}

test('workspace read/list/search are bounded and repo-relative', async () => {
  const ctx = await setup();
  try {
    const read = await ctx.tx.read({ root: ctx.root, path: 'tracked.txt', max_bytes: 5 });
    assert.equal(read.path, 'tracked.txt');
    assert.equal(read.content, 'alpha');
    assert.equal(read.truncated, true);
    assert.match(read.window_sha256, /^[0-9a-f]{64}$/);
    const listed = await ctx.tx.list({ root: ctx.root, path: '.', max_entries: 10 });
    assert.ok(
      listed.entries.some((entry) => entry.name === 'tracked.txt' && entry.type === 'file')
    );
    const searched = await ctx.tx.search({ root: ctx.root, query: 'alpha', max_results: 1 });
    assert.equal(searched.matches.length, 1);
    assert.equal(searched.truncated, true);
  } finally {
    await fs.rm(ctx.parent, { recursive: true, force: true });
  }
});
test('resolving the workspace root still enforces the requested kind', async () => {
  const ctx = await setup();
  try {
    // '.' resolves to the root itself; it must still fail kind: 'file'
    // instead of skipping the lstat/kind check and hitting a raw EISDIR.
    await assert.rejects(
      ctx.tx.read({ root: ctx.root, path: '.' }),
      (err) => err.code === 'WORKSPACE_INVALID_PATH',
    );
    const listed = await ctx.tx.list({ root: ctx.root, path: '.' });
    assert.ok(listed.entries.some((entry) => entry.name === 'tracked.txt'));
  } finally {
    await fs.rm(ctx.parent, { recursive: true, force: true });
  }
});

test('workspace search git inventory ignores ambient GIT_* routing env', async () => {
  const ctx = await setup();
  const sentinel = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-git-sentinel-'));
  process.env.GIT_DIR = path.join(sentinel, 'not-a-repo');
  process.env.GIT_WORK_TREE = sentinel;
  try {
    const searched = await ctx.tx.search({ root: ctx.root, query: 'alpha' });
    assert.ok(searched.matches.length >= 1);
  } finally {
    delete process.env.GIT_DIR;
    delete process.env.GIT_WORK_TREE;
    await fs.rm(ctx.parent, { recursive: true, force: true });
    await fs.rm(sentinel, { recursive: true, force: true });
  }
});

test('workspace patch requires active owner lease and exact fingerprint', async () => {
  const ctx = await setup();
  try {
    const claim = await ctx.guard.claim({ root: ctx.root, owner_id: 'agent:a' });
    const patched = await ctx.tx.patch({
      root: ctx.root,
      owner_id: 'agent:a',
      lease_id: claim.lease.lease_id,
      expected_fingerprint: claim.workspace.fingerprint,
      path: 'tracked.txt',
      old_string: 'beta',
      new_string: 'gamma',
    });
    assert.equal(await fs.readFile(path.join(ctx.root, 'tracked.txt'), 'utf8'), 'alpha\ngamma\n');
    assert.equal(patched.mutation.path, 'tracked.txt');
    assert.notEqual(patched.workspace.fingerprint, claim.workspace.fingerprint);
    await assert.rejects(
      ctx.tx.patch({
        root: ctx.root,
        owner_id: 'agent:a',
        lease_id: claim.lease.lease_id,
        expected_fingerprint: claim.workspace.fingerprint,
        path: 'tracked.txt',
        old_string: 'gamma',
        new_string: 'delta',
      }),
      (err) => err instanceof WorkspaceChangedError && err.code === 'WORKSPACE_CHANGED'
    );
  } finally {
    await fs.rm(ctx.parent, { recursive: true, force: true });
  }
});
test('snapshot and revert restore the claimed workspace state', async () => {
  const ctx = await setup();
  try {
    const claim = await ctx.guard.claim({ root: ctx.root, owner_id: 'agent:a' });
    const snap = await ctx.tx.snapshot({
      root: ctx.root,
      owner_id: 'agent:a',
      lease_id: claim.lease.lease_id,
      expected_fingerprint: claim.workspace.fingerprint,
      paths: ['tracked.txt'],
    });
    assert.match(snap.snapshot_id, /^snap_[0-9a-f]{32}$/);
    const patched = await ctx.tx.patch({
      root: ctx.root,
      owner_id: 'agent:a',
      lease_id: claim.lease.lease_id,
      expected_fingerprint: claim.workspace.fingerprint,
      path: 'tracked.txt',
      old_string: 'beta',
      new_string: 'changed',
    });
    const reverted = await ctx.tx.revert({
      root: ctx.root,
      owner_id: 'agent:a',
      lease_id: claim.lease.lease_id,
      expected_fingerprint: patched.workspace.fingerprint,
      snapshot_id: snap.snapshot_id,
    });
    assert.equal(await fs.readFile(path.join(ctx.root, 'tracked.txt'), 'utf8'), 'alpha\nbeta\n');
    assert.equal(reverted.mutation.files_changed[0].path, 'tracked.txt');
  } finally {
    await fs.rm(ctx.parent, { recursive: true, force: true });
  }
});

test('snapshot ids cannot escape the snapshot metadata directory', async () => {
  const ctx = await setup();
  try {
    await assert.rejects(ctx.fileEngine.snapshots.load('../../outside'), SnapshotNotFoundError);
  } finally {
    await fs.rm(ctx.parent, { recursive: true, force: true });
  }
});

test('workspace revert expected_hash refuses a stale restore target', async () => {
  const ctx = await setup();
  try {
    const claim = await ctx.guard.claim({ root: ctx.root, owner_id: 'agent:a' });
    const patched = await ctx.tx.patch({
      root: ctx.root,
      owner_id: 'agent:a',
      lease_id: claim.lease.lease_id,
      expected_fingerprint: claim.workspace.fingerprint,
      path: 'tracked.txt',
      old_string: 'beta',
      new_string: 'gamma',
    });
    await fs.writeFile(path.join(ctx.root, 'tracked.txt'), 'external\n');
    const drifted = await ctx.guard.identify(ctx.root);
    await assert.rejects(
      ctx.tx.revert({
        root: ctx.root,
        owner_id: 'agent:a',
        lease_id: claim.lease.lease_id,
        expected_fingerprint: drifted.fingerprint,
        expected_hash: patched.mutation.hash,
        snapshot_id: patched.mutation.snapshot_id,
      }),
      (err) => err instanceof StaleHashError && err.code === 'STALE_HASH'
    );
    assert.equal(await fs.readFile(path.join(ctx.root, 'tracked.txt'), 'utf8'), 'external\n');
  } finally {
    await fs.rm(ctx.parent, { recursive: true, force: true });
  }
});
