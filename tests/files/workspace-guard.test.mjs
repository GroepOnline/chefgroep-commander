import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { WorkspaceChangedError, WorkspaceGuard, inspectWorkspace } from '../../packages/files/src/index.js';
import { LeaseError, LeaseRegistry } from '../../packages/jobs/src/index.js';

function git(root, ...args) {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

async function repo() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-workspace-'));
  git(root, 'init', '-q');
  git(root, 'config', 'user.email', 'test@example.invalid');
  git(root, 'config', 'user.name', 'Commander Test');
  await fs.writeFile(path.join(root, 'tracked.txt'), 'one\n');
  git(root, 'add', 'tracked.txt');
  git(root, 'commit', '-qm', 'initial');
  return root;
}

test('workspace fingerprint binds git HEAD and working tree state without exposing paths', async () => {
  const root = await repo();
  try {
    const clean = inspectWorkspace(root);
    assert.match(clean.workspace_id, /^ws_[0-9a-f]{32}$/);
    assert.match(clean.head_sha, /^[0-9a-f]{40}$/);
    assert.equal(clean.dirty, false);
    assert.equal(Object.hasOwn(clean, 'status'), false);
    await fs.writeFile(path.join(root, 'tracked.txt'), 'two\n');
    const dirty = inspectWorkspace(root);
    assert.equal(dirty.dirty, true);
    assert.notEqual(dirty.fingerprint, clean.fingerprint);
    await fs.writeFile(path.join(root, 'untracked-secret-name.txt'), 'x');
    const withUntracked = inspectWorkspace(root);
    assert.notEqual(withUntracked.fingerprint, dirty.fingerprint);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('workspace owner lease rejects a competing writer and stale fingerprint', async () => {
  const root = await repo();
  let now = 20_000;
  const leases = new LeaseRegistry({ now: () => now, defaultTtlMs: 100 });
  const guard = new WorkspaceGuard({ leases });
  try {
    const claimed = guard.claim({ root, owner_id: 'agent:a' });
    assert.equal(guard.assertMutation({
      root,
      lease_id: claimed.lease.lease_id,
      owner_id: 'agent:a',
      expected_fingerprint: claimed.workspace.fingerprint,
    }).workspace.fingerprint, claimed.workspace.fingerprint);
    assert.throws(
      () => guard.claim({ root, owner_id: 'agent:b' }),
      (err) => err instanceof LeaseError && err.code === 'LEASE_CONFLICT',
    );
    await fs.writeFile(path.join(root, 'tracked.txt'), 'changed\n');
    assert.throws(
      () => guard.assertMutation({
        root,
        lease_id: claimed.lease.lease_id,
        owner_id: 'agent:a',
        expected_fingerprint: claimed.workspace.fingerprint,
      }),
      (err) => err instanceof WorkspaceChangedError && err.code === 'WORKSPACE_CHANGED',
    );
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('workspace lease expires and can be claimed by the next owner', async () => {
  const root = await repo();
  let now = 30_000;
  const leases = new LeaseRegistry({ now: () => now, defaultTtlMs: 50 });
  const guard = new WorkspaceGuard({ leases });
  try {
    guard.claim({ root, owner_id: 'agent:a' });
    now = 30_051;
    const next = guard.claim({ root, owner_id: 'agent:b' });
    assert.equal(next.lease.owner_id, 'agent:b');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
