import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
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
  git(root, 'config', 'maintenance.auto', 'false');
  git(root, 'config', 'gc.auto', '0');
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

test('workspace search preserves deterministic ordering, slicing, case-insensitivity, binary/size skipping, and early truncation', async () => {
  const ctx = await setup();
  try {
    await fs.mkdir(path.join(ctx.root, 'a', 'nested'), { recursive: true });
    await fs.mkdir(path.join(ctx.root, 'b', 'nested'), { recursive: true });
    const longLine = `PREFIX-${'z'.repeat(1200)}-Needle-END`;
    await fs.writeFile(
      path.join(ctx.root, 'a', 'nested', '01.txt'),
      `miss\nfirst Needle line\nthird NEEDLE line\n`
    );
    await fs.writeFile(path.join(ctx.root, 'a', 'nested', '02.txt'), `${longLine}\n`);
    await fs.writeFile(
      path.join(ctx.root, 'a', 'nested', 'bin.dat'),
      Buffer.from('Needle\0binary\n')
    );
    await fs.writeFile(
      path.join(ctx.root, 'a', 'nested', 'oversized.txt'),
      `${'x'.repeat(512 * 1024 + 10)}Needle\n`
    );
    await fs.writeFile(path.join(ctx.root, 'b', 'nested', '01.txt'), 'final needle hit\n');

    const full = await ctx.tx.search({
      root: ctx.root,
      query: 'needle',
      ignore_case: true,
      max_results: 10,
    });
    assert.equal(full.truncated, false);
    assert.deepEqual(full.matches, [
      { path: 'a/nested/01.txt', line: 2, text: 'first Needle line' },
      { path: 'a/nested/01.txt', line: 3, text: 'third NEEDLE line' },
      { path: 'a/nested/02.txt', line: 1, text: longLine.slice(0, 1000) },
      { path: 'b/nested/01.txt', line: 1, text: 'final needle hit' },
    ]);

    const truncated = await ctx.tx.search({
      root: ctx.root,
      query: 'needle',
      ignore_case: true,
      max_results: 2,
    });
    assert.equal(truncated.truncated, true);
    assert.deepEqual(truncated.matches, [
      { path: 'a/nested/01.txt', line: 2, text: 'first Needle line' },
      { path: 'a/nested/01.txt', line: 3, text: 'third NEEDLE line' },
    ]);
  } finally {
    await fs.rm(ctx.parent, { recursive: true, force: true });
  }
});

test('workspace search revalidates ancestor directories per file and skips nested symlinks', async (t) => {
  const ctx = await setup();
  try {
    const sharedDir = path.join(ctx.root, 'shared');
    const deepDir = path.join(sharedDir, 'deep');
    await fs.mkdir(deepDir, { recursive: true });
    for (let i = 0; i < 6; i += 1) {
      await fs.writeFile(path.join(deepDir, `file-${i}.txt`), `content-${i}\n`);
    }
    const outsideFile = path.join(ctx.parent, 'outside-secret.txt');
    await fs.writeFile(outsideFile, 'symlink-secret-marker\n');
    await fs.symlink(outsideFile, path.join(deepDir, 'nested-link.txt'));
    const outsideDir = path.join(ctx.parent, 'outside-dir');
    await fs.mkdir(outsideDir);
    await fs.writeFile(path.join(outsideDir, 'in-dir.txt'), 'symlink-secret-marker\n');
    await fs.symlink(outsideDir, path.join(sharedDir, 'linked-dir'));

    const counts = new Map();
    const origLstat = fs.lstat.bind(fs);
    t.mock.method(fs, 'lstat', async (target, ...args) => {
      counts.set(target, (counts.get(target) ?? 0) + 1);
      return origLstat(target, ...args);
    });

    const first = await ctx.tx.search({ root: ctx.root, query: 'symlink-secret-marker' });
    assert.deepEqual(first.matches, []);
    assert.ok(
      (counts.get(sharedDir) ?? 0) >= 7,
      'shared ancestor dir must be revalidated via lstat on every file open'
    );
    assert.ok(
      (counts.get(deepDir) ?? 0) >= 7,
      'nested ancestor dir must be revalidated via lstat on every file open'
    );
    assert.equal(
      counts.get(path.join(deepDir, 'nested-link.txt')),
      1,
      'leaf symlink must still be lstat checked'
    );

    const second = await ctx.tx.search({ root: ctx.root, query: 'content-5' });
    assert.deepEqual(second.matches, [
      { path: 'shared/deep/file-5.txt', line: 1, text: 'content-5' },
    ]);
  } finally {
    await fs.rm(ctx.parent, { recursive: true, force: true });
  }
});

test('workspace search reuses worker buffers and bounds allocations on multi-hundred-file repos', async (t) => {
  const ctx = await setup();
  try {
    const dirs = 15;
    const filesPerDir = 20;
    for (let d = 0; d < dirs; d += 1) {
      const dir = path.join(ctx.root, `pkg-${String(d).padStart(2, '0')}`, 'src');
      await fs.mkdir(dir, { recursive: true });
      await Promise.all(
        Array.from({ length: filesPerDir }, (_, f) =>
          fs.writeFile(
            path.join(dir, `mod-${String(f).padStart(2, '0')}.js`),
            `export const value_${d}_${f} = ${d * 100 + f};\n`
          )
        )
      );
    }
    git(ctx.root, 'add', '.');
    git(ctx.root, 'commit', '-qm', 'benchmark fixture');

    let allocBytes = 0;
    let allocCount = 0;
    const origAlloc = Buffer.alloc;
    t.mock.method(Buffer, 'alloc', (size, ...rest) => {
      allocBytes += size;
      allocCount += 1;
      return origAlloc.call(Buffer, size, ...rest);
    });

    const t0 = performance.now();
    const miss = await ctx.tx.search({ root: ctx.root, query: '__nonexistent_symbol_999__' });
    const elapsedMs = performance.now() - t0;

    assert.equal(miss.matches.length, 0);
    assert.equal(miss.truncated, false);
    assert.ok(
      allocBytes < 20 * 1024 * 1024,
      `expected < 20 MiB allocated across ${dirs * filesPerDir} files, got ${(allocBytes / (1024 * 1024)).toFixed(2)} MiB (${allocCount} allocs, ${elapsedMs.toFixed(1)} ms)`
    );
    assert.ok(
      allocCount <= 32,
      `expected bounded worker buffer reuse (<= 32 allocs), got ${allocCount}`
    );

    const hit = await ctx.tx.search({ root: ctx.root, query: 'value_14_19' });
    assert.deepEqual(hit.matches, [
      { path: 'pkg-14/src/mod-19.js', line: 1, text: 'export const value_14_19 = 1419;' },
    ]);
  } finally {
    await fs.rm(ctx.parent, { recursive: true, force: true });
  }
});

test('patch and revert reuse verified metadata, skip dry_run post-checks, and fall back for .git paths', async (t) => {
  const ctx = await setup();
  const bin = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-tx-git-count-'));
  const logFile = path.join(bin, 'git-calls.log');
  t.after(async () => {
    await fs.rm(bin, { recursive: true, force: true });
    await fs.rm(ctx.parent, { recursive: true, force: true });
  });
  const originalPath = process.env.PATH;
  const quotedPath = originalPath.replaceAll("'", "'\\''");
  const quotedLog = logFile.replaceAll("'", "'\\''");
  await fs.writeFile(
    path.join(bin, 'git'),
    `#!/bin/sh
set -eu
cmd=""
prev=""
for arg in "$@"; do
  if [ "$prev" = "-c" ] || [ "$prev" = "-C" ]; then
    prev=""
    continue
  fi
  case "$arg" in
    --no-optional-locks) ;;
    -c|-C) prev="$arg" ;;
    *)
      if [ -z "$cmd" ]; then cmd="$arg"; fi
      ;;
  esac
done
printf '%s\\n' "$cmd" >> '${quotedLog}'
export PATH='${quotedPath}'
exec git "$@"
`,
    { mode: 0o700 }
  );

  const filesModuleUrl = new URL('../../packages/files/src/index.js', import.meta.url).href;
  const jobsModuleUrl = new URL('../../packages/jobs/src/index.js', import.meta.url).href;
  const policyModuleUrl = new URL('../../packages/policy/src/index.js', import.meta.url).href;
  const script = `
    import fs from 'node:fs/promises';
    import path from 'node:path';
    const { FileEngine, WorkspaceGuard, WorkspaceTransactionEngine, inspectWorkspace } = await import(${JSON.stringify(filesModuleUrl)});
    const { LeaseRegistry } = await import(${JSON.stringify(jobsModuleUrl)});
    const { Policy } = await import(${JSON.stringify(policyModuleUrl)});

    const [root, snapshots, logFile] = process.argv.slice(1);
    const readCalls = async () => {
      const raw = await fs.readFile(logFile, 'utf8').catch(() => '');
      return raw ? raw.trim().split('\\n') : [];
    };
    const clearCalls = () => fs.writeFile(logFile, '');

    const policy = Policy.sandboxed({ allowedDirectories: [root] });
    const fileEngine = new FileEngine({ allowedDirectories: [root], snapshotDir: snapshots, cwd: root, policy });
    const guard = new WorkspaceGuard({ leases: new LeaseRegistry({ defaultTtlMs: 60_000 }) });
    const tx = new WorkspaceTransactionEngine({ fileEngine, workspaceGuard: guard });

    const claim = await guard.claim({ root, owner_id: 'agent:a' });
    const snap = await tx.snapshot({
      root,
      owner_id: 'agent:a',
      lease_id: claim.lease.lease_id,
      expected_fingerprint: claim.workspace.fingerprint,
      paths: ['tracked.txt'],
    });

    // 1. Dry-run patch: 5 pre-mutation git calls, 0 post-mutation calls
    await clearCalls();
    const dryPatch = await tx.patch({
      root,
      owner_id: 'agent:a',
      lease_id: claim.lease.lease_id,
      expected_fingerprint: claim.workspace.fingerprint,
      path: 'tracked.txt',
      old_string: 'beta',
      new_string: 'gamma',
      dry_run: true,
    });
    const dryPatchCalls = await readCalls();

    // 2. Real patch on regular tracked file: 5 pre + 1 post status = 6 calls
    await clearCalls();
    const patched = await tx.patch({
      root,
      owner_id: 'agent:a',
      lease_id: claim.lease.lease_id,
      expected_fingerprint: claim.workspace.fingerprint,
      path: 'tracked.txt',
      old_string: 'beta',
      new_string: 'gamma',
    });
    const patchCalls = await readCalls();
    const fullAfterPatch = await inspectWorkspace(root);

    // 3. Dry-run revert: 5 pre-mutation git calls, 0 post-mutation calls
    await clearCalls();
    const dryRevert = await tx.revert({
      root,
      owner_id: 'agent:a',
      lease_id: claim.lease.lease_id,
      expected_fingerprint: patched.workspace.fingerprint,
      snapshot_id: snap.snapshot_id,
      dry_run: true,
    });
    const dryRevertCalls = await readCalls();

    // 4. Real revert on regular tracked file: 5 pre + 1 post status = 6 calls
    await clearCalls();
    const reverted = await tx.revert({
      root,
      owner_id: 'agent:a',
      lease_id: claim.lease.lease_id,
      expected_fingerprint: patched.workspace.fingerprint,
      snapshot_id: snap.snapshot_id,
    });
    const revertCalls = await readCalls();
    const fullAfterRevert = await inspectWorkspace(root);

    // 5. Patch and revert touching .git/description fall back to full inspection (10 calls each)
    await fs.writeFile(path.join(root, '.git', 'description'), 'original description\\n');
    const beforeGitEdit = await inspectWorkspace(root);
    const gitSnap = await tx.snapshot({
      root,
      owner_id: 'agent:a',
      lease_id: claim.lease.lease_id,
      expected_fingerprint: beforeGitEdit.fingerprint,
      paths: ['.git/description'],
    });

    await clearCalls();
    const gitPatched = await tx.patch({
      root,
      owner_id: 'agent:a',
      lease_id: claim.lease.lease_id,
      expected_fingerprint: beforeGitEdit.fingerprint,
      path: '.git/description',
      old_string: 'original',
      new_string: 'updated',
    });
    const gitPatchCalls = await readCalls();

    await clearCalls();
    const gitReverted = await tx.revert({
      root,
      owner_id: 'agent:a',
      lease_id: claim.lease.lease_id,
      expected_fingerprint: gitPatched.workspace.fingerprint,
      snapshot_id: gitSnap.snapshot_id,
    });
    const gitRevertCalls = await readCalls();

    console.log(JSON.stringify({
      claimWorkspace: claim.workspace,
      dryPatchWorkspace: dryPatch.workspace,
      dryPatchCalls,
      patchedWorkspace: patched.workspace,
      fullAfterPatch,
      patchCalls,
      dryRevertWorkspace: dryRevert.workspace,
      dryRevertCalls,
      revertedWorkspace: reverted.workspace,
      fullAfterRevert,
      revertCalls,
      gitPatchCalls,
      gitRevertCalls,
      gitRevertedWorkspace: gitReverted.workspace,
    }));
  `;

  const child = spawnSync(
    process.execPath,
    ['--input-type=module', '-e', script, ctx.root, path.join(ctx.parent, 'snapshots'), logFile],
    {
      encoding: 'utf8',
      env: { ...process.env, PATH: `${bin}${path.delimiter}${originalPath}` },
    }
  );
  assert.equal(child.status, 0, child.stderr);
  const out = JSON.parse(child.stdout);

  assert.deepEqual(out.dryPatchWorkspace, out.claimWorkspace);
  assert.equal(out.dryPatchCalls.length, 5);
  assert.deepEqual(out.patchedWorkspace, out.fullAfterPatch);
  assert.equal(out.patchCalls.length, 6);
  assert.equal(out.patchCalls[5], 'status');

  assert.deepEqual(out.dryRevertWorkspace, out.patchedWorkspace);
  assert.equal(out.dryRevertCalls.length, 5);
  assert.deepEqual(out.revertedWorkspace, out.fullAfterRevert);
  assert.equal(out.revertCalls.length, 6);
  assert.equal(out.revertCalls[5], 'status');

  assert.equal(out.gitPatchCalls.length, 10);
  assert.equal(out.gitRevertCalls.length, 10);
  assert.equal(out.gitRevertedWorkspace.dirty, false);
});

