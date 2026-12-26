import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import test from 'node:test';
import {
  FileEngine,
  WorkspaceChangedError,
  WorkspaceGuard,
  WorkspaceTransactionEngine,
  inspectWorkspace,
} from '../../packages/files/src/index.js';
import { LeaseError, LeaseRegistry } from '../../packages/jobs/src/index.js';
import { Policy } from '../../packages/policy/src/index.js';

function git(root, ...args) {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8' });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}

async function repo() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-workspace-'));
  git(root, 'init', '-q');
  // Detached auto maintenance outlives `git commit` and races recursive cleanup.
  git(root, 'config', 'maintenance.auto', 'false');
  git(root, 'config', 'gc.auto', '0');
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
    const clean = await inspectWorkspace(root);
    assert.match(clean.workspace_id, /^ws_[0-9a-f]{32}$/);
    assert.match(clean.head_sha, /^[0-9a-f]{40}$/);
    assert.equal(clean.dirty, false);
    assert.equal(Object.hasOwn(clean, 'status'), false);
    await fs.writeFile(path.join(root, 'tracked.txt'), 'two\n');
    const dirty = await inspectWorkspace(root);
    assert.equal(dirty.dirty, true);
    assert.notEqual(dirty.fingerprint, clean.fingerprint);
    await fs.writeFile(path.join(root, 'untracked-secret-name.txt'), 'x');
    const withUntracked = await inspectWorkspace(root);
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
    const claimed = await guard.claim({ root, owner_id: 'agent:a' });
    assert.equal(
      (
        await guard.assertMutation({
          root,
          lease_id: claimed.lease.lease_id,
          owner_id: 'agent:a',
          expected_fingerprint: claimed.workspace.fingerprint,
        })
      ).workspace.fingerprint,
      claimed.workspace.fingerprint
    );
    await assert.rejects(
      () => guard.claim({ root, owner_id: 'agent:b' }),
      (err) => err instanceof LeaseError && err.code === 'LEASE_CONFLICT'
    );
    await fs.writeFile(path.join(root, 'tracked.txt'), 'changed\n');
    await assert.rejects(
      () =>
        guard.assertMutation({
          root,
          lease_id: claimed.lease.lease_id,
          owner_id: 'agent:a',
          expected_fingerprint: claimed.workspace.fingerprint,
        }),
      (err) => err instanceof WorkspaceChangedError && err.code === 'WORKSPACE_CHANGED'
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
    await guard.claim({ root, owner_id: 'agent:a' });
    now = 30_051;
    const next = await guard.claim({ root, owner_id: 'agent:b' });
    assert.equal(next.lease.owner_id, 'agent:b');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('inspectWorkspace and WorkspaceTransactionEngine.search yield the event loop on multi-file repos', async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-workspace-async-'));
  const root = path.join(parent, 'repo');
  const snapshots = path.join(parent, 'snapshots');
  await fs.mkdir(root);
  git(root, 'init', '-q');
  // Detached auto maintenance outlives `git commit` and races recursive cleanup.
  git(root, 'config', 'maintenance.auto', 'false');
  git(root, 'config', 'gc.auto', '0');
  git(root, 'config', 'user.email', 'test@example.invalid');
  git(root, 'config', 'user.name', 'Commander Test');

  try {
    const fileCount = 400;
    await Promise.all(
      Array.from({ length: fileCount }, (_, i) =>
        fs.writeFile(
          path.join(root, `file-${String(i).padStart(4, '0')}.txt`),
          `line-${i}\n${i === fileCount - 1 ? 'async-needle-marker\n' : ''}`
        )
      )
    );
    git(root, 'add', '.');
    git(root, 'commit', '-qm', 'multi-file fixture');

    const policy = Policy.sandboxed({ allowedDirectories: [root] });
    const fileEngine = new FileEngine({
      allowedDirectories: [root],
      snapshotDir: snapshots,
      cwd: root,
      policy,
    });
    const guard = new WorkspaceGuard({ leases: new LeaseRegistry({ defaultTtlMs: 60_000 }) });
    const tx = new WorkspaceTransactionEngine({ fileEngine, workspaceGuard: guard });

    const measureNonBlocking = async (op) => {
      const delay = monitorEventLoopDelay({ resolution: 1 });
      let ticks = 0;
      delay.enable();
      const timer = setInterval(() => {
        ticks += 1;
      }, 1);
      try {
        const result = await op();
        return { result, ticks, maxLagMs: delay.max / 1e6 };
      } finally {
        clearInterval(timer);
        delay.disable();
      }
    };

    const inspectRun = await measureNonBlocking(() => inspectWorkspace(root));
    assert.equal(inspectRun.result.dirty, false);
    assert.ok(
      inspectRun.ticks > 0,
      `expected event loop ticks during inspectWorkspace, got ${inspectRun.ticks} (maxLagMs=${inspectRun.maxLagMs.toFixed(2)})`
    );

    const searchRun = await measureNonBlocking(() =>
      tx.search({ root, query: 'async-needle-marker' })
    );
    assert.equal(searchRun.result.matches.length, 1);
    assert.ok(
      searchRun.ticks > 0,
      `expected event loop ticks during search, got ${searchRun.ticks} (maxLagMs=${searchRun.maxLagMs.toFixed(2)})`
    );
  } finally {
    await fs.rm(parent, { recursive: true, force: true });
  }
});
