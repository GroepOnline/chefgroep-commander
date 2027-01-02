import assert from 'node:assert/strict';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { LeaseError, LeaseRegistry } from '../../packages/jobs/src/index.js';

test('lease acquire is retry-safe for one owner and conflicts for another', () => {
  let now = 1_000;
  const leases = new LeaseRegistry({ now: () => now, defaultTtlMs: 100 });
  const first = leases.acquire({ resource_id: 'job:job_a', owner_id: 'agent:a' });
  const retry = leases.acquire({ resource_id: 'job:job_a', owner_id: 'agent:a' });
  assert.deepEqual(retry, first);
  assert.throws(
    () => leases.acquire({ resource_id: 'job:job_a', owner_id: 'agent:b' }),
    (err) => err instanceof LeaseError && err.code === 'LEASE_CONFLICT',
  );
});

test('re-acquire by the same owner refreshes the lease expiry', () => {
  let now = 1_000;
  const leases = new LeaseRegistry({ now: () => now, defaultTtlMs: 100 });
  const first = leases.acquire({ resource_id: 'job:job_b', owner_id: 'agent:a' });
  now += 90;
  const again = leases.acquire({ resource_id: 'job:job_b', owner_id: 'agent:a' });
  assert.equal(again.lease_id, first.lease_id);
  assert.equal(again.expires_at_ms, 1_190);
  // Past the original deadline the lease is still owned, not reaped.
  now = 1_150;
  assert.equal(leases.reap().length, 0);
  assert.equal(leases.get('job:job_b').lease_id, first.lease_id);
  assert.throws(
    () => leases.acquire({ resource_id: 'job:job_b', owner_id: 'agent:b' }),
    (err) => err instanceof LeaseError && err.code === 'LEASE_CONFLICT',
  );
});

test('re-acquire never shortens an existing longer lease', () => {
  let now = 1_000;
  const leases = new LeaseRegistry({ now: () => now, defaultTtlMs: 100 });
  const first = leases.acquire({ resource_id: 'job:job_long', owner_id: 'agent:a', ttl_ms: 10_000 });
  now += 10;
  const again = leases.acquire({ resource_id: 'job:job_long', owner_id: 'agent:a' });
  assert.equal(again.expires_at_ms, first.expires_at_ms);
  // Past the default TTL but before the original long deadline.
  now = 1_100;
  assert.equal(leases.reap().length, 0);
  assert.equal(leases.get('job:job_long').lease_id, first.lease_id);
});

test('renew extends a finite lease and reap makes expiry fail closed', () => {
  let now = 5_000;
  const leases = new LeaseRegistry({ now: () => now, defaultTtlMs: 100 });
  const first = leases.acquire({ resource_id: 'session:ses_a', owner_id: 'agent:a' });
  now += 50;
  const renewed = leases.renew({
    resource_id: first.resource_id, lease_id: first.lease_id, owner_id: first.owner_id, ttl_ms: 200,
  });
  assert.equal(renewed.revision, 2);
  assert.equal(renewed.expires_at_ms, 5_250);
  now = 5_251;
  assert.equal(leases.reap().length, 1);
  assert.throws(
    () => leases.assertOwned({ resource_id: first.resource_id, lease_id: first.lease_id, owner_id: first.owner_id }),
    (err) => err instanceof LeaseError && err.code === 'LEASE_EXPIRED',
  );
});

test('lease state survives restart without reviving expired entries', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-leases-'));
  const filePath = path.join(dir, 'leases.json');
  let now = 10_000;
  try {
    const first = new LeaseRegistry({ filePath, now: () => now, defaultTtlMs: 100 });
    const lease = first.acquire({ resource_id: 'workspace:ws_a', owner_id: 'agent:a' });
    const second = new LeaseRegistry({ filePath, now: () => now, defaultTtlMs: 100 });
    assert.equal(second.assertOwned({
      resource_id: lease.resource_id, lease_id: lease.lease_id, owner_id: lease.owner_id,
    }).lease_id, lease.lease_id);
    now = 10_101;
    const third = new LeaseRegistry({ filePath, now: () => now, defaultTtlMs: 100 });
    assert.equal(third.list().length, 0);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('malformed persistent lease state fails closed', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-leases-bad-'));
  const filePath = path.join(dir, 'leases.json');
  try {
    await fs.writeFile(filePath, '{broken');
    assert.throws(
      () => new LeaseRegistry({ filePath }),
      (err) => err instanceof LeaseError && err.code === 'LEASE_STATE_INVALID',
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('WAL replays acquire, re-acquire, renew, and release tombstones across restart with 0o600 permissions', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-leases-wal-'));
  const nestedDir = path.join(dir, 'nested');
  const filePath = path.join(nestedDir, 'control-leases.json');
  const walPath = `${filePath}.wal`;
  let now = 20_000;
  try {
    const first = new LeaseRegistry({ filePath, maxEntries: 16, compactThreshold: 16, now: () => now });
    const a = first.acquire({ resource_id: 'workspace:ws_a', owner_id: 'agent:a', ttl_ms: 1_000 });
    const b = first.acquire({ resource_id: 'workspace:ws_b', owner_id: 'agent:b', ttl_ms: 1_000 });
    now += 100;
    const aRenewed = first.renew({
      resource_id: a.resource_id, lease_id: a.lease_id, owner_id: a.owner_id, ttl_ms: 2_000,
    });
    const bReleased = first.release({
      resource_id: b.resource_id, lease_id: b.lease_id, owner_id: b.owner_id,
    });
    assert.equal(bReleased.lease_id, b.lease_id);

    assert.equal(fsSync.existsSync(walPath), true);
    if (process.platform !== 'win32') {
      assert.equal(fsSync.statSync(nestedDir).mode & 0o777, 0o700);
      assert.equal(fsSync.statSync(filePath).mode & 0o777, 0o600);
      assert.equal(fsSync.statSync(walPath).mode & 0o777, 0o600);
    }
    const walLines = fsSync.readFileSync(walPath, 'utf8').trimEnd().split('\n');
    assert.equal(walLines.length, 4);

    const restarted = new LeaseRegistry({ filePath, maxEntries: 16, compactThreshold: 16, now: () => now });
    const loadedA = restarted.get('workspace:ws_a');
    assert.deepEqual(loadedA, aRenewed);
    assert.equal(restarted.get('workspace:ws_b'), null);
    assert.equal(restarted.list().length, 1);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('legacy control-leases.json without WAL loads cleanly and accepts subsequent WAL mutations', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-leases-legacy-'));
  const filePath = path.join(dir, 'control-leases.json');
  let now = 30_000;
  try {
    const legacyLease = {
      lease_id: 'lease_0123456789abcdef0123456789abcdef',
      resource_id: 'job:legacy_1',
      owner_id: 'agent:legacy',
      acquired_at_ms: now - 100,
      expires_at_ms: now + 5_000,
      revision: 1,
    };
    fsSync.writeFileSync(filePath, `${JSON.stringify({ schema: 'commander.leases.v1', leases: [legacyLease] })}\n`, { mode: 0o600 });

    const reg = new LeaseRegistry({ filePath, compactThreshold: 10, now: () => now });
    assert.deepEqual(reg.get('job:legacy_1'), legacyLease);
    now += 200;
    const renewed = reg.renew({
      resource_id: legacyLease.resource_id,
      lease_id: legacyLease.lease_id,
      owner_id: legacyLease.owner_id,
      ttl_ms: 10_000,
    });
    assert.equal(renewed.revision, 2);

    const restarted = new LeaseRegistry({ filePath, compactThreshold: 10, now: () => now });
    assert.deepEqual(restarted.get('job:legacy_1'), renewed);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('truncated and malformed WAL lines fail closed with LEASE_STATE_INVALID', async () => {
  const validLease = {
    lease_id: 'lease_0123456789abcdef0123456789abcdef',
    resource_id: 'job:job_1',
    owner_id: 'agent:a',
    acquired_at_ms: 1_000,
    expires_at_ms: 9_999_999_999_999,
    revision: 1,
  };
  const cases = [
    { name: 'truncated mid-JSON', content: '{"schema":"commander.leases.v1","op":"upsert"' },
    { name: 'missing trailing newline', content: JSON.stringify({ schema: 'commander.leases.v1', op: 'upsert', lease: validLease }) },
    { name: 'malformed JSON line', content: '{bad json}\n' },
    { name: 'blank line in journal', content: '\n' },
    { name: 'wrong schema', content: `${JSON.stringify({ schema: 'wrong.v1', op: 'upsert', lease: validLease })}\n` },
    { name: 'unknown op', content: `${JSON.stringify({ schema: 'commander.leases.v1', op: 'noop' })}\n` },
    { name: 'invalid upsert lease_id', content: `${JSON.stringify({ schema: 'commander.leases.v1', op: 'upsert', lease: { ...validLease, lease_id: '123-bad' } })}\n` },
    { name: 'invalid upsert timing', content: `${JSON.stringify({ schema: 'commander.leases.v1', op: 'upsert', lease: { ...validLease, expires_at_ms: 'soon' } })}\n` },
    { name: 'invalid delete resource_id', content: `${JSON.stringify({ schema: 'commander.leases.v1', op: 'delete', resource_id: ' bad id ' })}\n` },
  ];

  for (const tc of cases) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-leases-corrupt-'));
    const filePath = path.join(dir, 'control-leases.json');
    try {
      fsSync.writeFileSync(`${filePath}.wal`, tc.content, 'utf8');
      assert.throws(
        () => new LeaseRegistry({ filePath }),
        (err) => err instanceof LeaseError && err.code === 'LEASE_STATE_INVALID',
        tc.name,
      );
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  }
});

test('automatic compaction triggers at compactThreshold and crash window stale WAL replays safely', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-leases-compact-'));
  const filePath = path.join(dir, 'control-leases.json');
  const walPath = `${filePath}.wal`;
  let now = 40_000;
  try {
    const reg = new LeaseRegistry({ filePath, maxEntries: 8, compactThreshold: 4, now: () => now });
    const l0 = reg.acquire({ resource_id: 'job:j0', owner_id: 'agent:a', ttl_ms: 5_000 });
    const l1 = reg.acquire({ resource_id: 'job:j1', owner_id: 'agent:a', ttl_ms: 5_000 });
    reg.acquire({ resource_id: 'job:j2', owner_id: 'agent:a', ttl_ms: 5_000 });
    assert.equal(fsSync.readFileSync(walPath, 'utf8').trimEnd().split('\n').length, 3);
    assert.equal(JSON.parse(fsSync.readFileSync(filePath, 'utf8')).leases.length, 0);

    // 4th mutation hits compactThreshold=4 -> compacts snapshot and removes WAL.
    reg.release({ resource_id: l1.resource_id, lease_id: l1.lease_id, owner_id: l1.owner_id });
    assert.equal(fsSync.readdirSync(dir).includes(path.basename(walPath)), false);
    const snap = JSON.parse(fsSync.readFileSync(filePath, 'utf8'));
    assert.equal(snap.leases.length, 2);
    assert.deepEqual(snap.leases.map((l) => l.resource_id).sort(), ['job:j0', 'job:j2']);

    // Additional mutation creates new WAL; simulate crash between rename and unlink.
    now += 100;
    const renewed0 = reg.renew({ resource_id: l0.resource_id, lease_id: l0.lease_id, owner_id: l0.owner_id, ttl_ms: 6_000 });
    const staleWal = fsSync.readFileSync(walPath, 'utf8');
    reg.compact();
    fsSync.writeFileSync(walPath, staleWal, { mode: 0o600, flag: 'wx' });

    const restarted = new LeaseRegistry({ filePath, maxEntries: 8, compactThreshold: 4, now: () => now });
    assert.deepEqual(restarted.get('job:j0'), renewed0);
    assert.equal(restarted.get('job:j1'), null);
    assert.equal(restarted.list().length, 2);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('read-only get, assertOwned, and list perform zero disk writes even when leases expire', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-leases-reads-'));
  const filePath = path.join(dir, 'control-leases.json');
  let now = 50_000;
  try {
    const reg = new LeaseRegistry({ filePath, maxEntries: 16, compactThreshold: 16, now: () => now });
    const active = reg.acquire({ resource_id: 'job:active', owner_id: 'agent:a', ttl_ms: 10_000 });
    reg.acquire({ resource_id: 'job:short', owner_id: 'agent:b', ttl_ms: 50 });
    now += 100;

    const origWrite = fsSync.writeFileSync;
    const origAppend = fsSync.appendFileSync;
    const origRename = fsSync.renameSync;
    const origMkdir = fsSync.mkdirSync;
    let ioCalls = 0;
    fsSync.writeFileSync = (...args) => { ioCalls += 1; return origWrite.apply(fsSync, args); };
    fsSync.appendFileSync = (...args) => { ioCalls += 1; return origAppend.apply(fsSync, args); };
    fsSync.renameSync = (...args) => { ioCalls += 1; return origRename.apply(fsSync, args); };
    fsSync.mkdirSync = (...args) => { ioCalls += 1; return origMkdir.apply(fsSync, args); };
    try {
      assert.equal(reg.get('job:short'), null);
      assert.equal(reg.get('job:active').lease_id, active.lease_id);
      assert.equal(
        reg.assertOwned({ resource_id: active.resource_id, lease_id: active.lease_id, owner_id: active.owner_id }).lease_id,
        active.lease_id,
      );
      assert.equal(reg.list().length, 1);
      assert.equal(ioCalls, 0);
    } finally {
      fsSync.writeFileSync = origWrite;
      fsSync.appendFileSync = origAppend;
      fsSync.renameSync = origRename;
      fsSync.mkdirSync = origMkdir;
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('expiring a lease before acquire, renew, or release triggers one WAL append and zero full-snapshot rewrites', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-leases-single-write-'));
  const filePath = path.join(dir, 'control-leases.json');
  let now = 60_000;
  try {
    const reg = new LeaseRegistry({ filePath, maxEntries: 64, compactThreshold: 64, now: () => now });
    const target = reg.acquire({ resource_id: 'job:target', owner_id: 'agent:a', ttl_ms: 10_000 });
    const toRelease = reg.acquire({ resource_id: 'job:release', owner_id: 'agent:a', ttl_ms: 10_000 });
    reg.acquire({ resource_id: 'job:exp1', owner_id: 'agent:b', ttl_ms: 10 });
    reg.acquire({ resource_id: 'job:exp2', owner_id: 'agent:b', ttl_ms: 20 });
    reg.acquire({ resource_id: 'job:exp3', owner_id: 'agent:b', ttl_ms: 30 });

    const countOps = (fn) => {
      const origAppend = fsSync.appendFileSync;
      const origRename = fsSync.renameSync;
      const origMkdir = fsSync.mkdirSync;
      let appends = 0;
      let renames = 0;
      let mkdirs = 0;
      fsSync.appendFileSync = (...args) => { appends += 1; return origAppend.apply(fsSync, args); };
      fsSync.renameSync = (...args) => { renames += 1; return origRename.apply(fsSync, args); };
      fsSync.mkdirSync = (...args) => { mkdirs += 1; return origMkdir.apply(fsSync, args); };
      try {
        fn();
      } finally {
        fsSync.appendFileSync = origAppend;
        fsSync.renameSync = origRename;
        fsSync.mkdirSync = origMkdir;
      }
      return { appends, renames, mkdirs };
    };

    now += 15; // job:exp1 expired
    assert.deepEqual(
      countOps(() => reg.acquire({ resource_id: 'job:fresh', owner_id: 'agent:c', ttl_ms: 10_000 })),
      { appends: 1, renames: 0, mkdirs: 0 },
    );

    now += 10; // job:exp2 expired
    assert.deepEqual(
      countOps(() => reg.renew({
        resource_id: target.resource_id, lease_id: target.lease_id, owner_id: target.owner_id, ttl_ms: 10_000,
      })),
      { appends: 1, renames: 0, mkdirs: 0 },
    );

    now += 10; // job:exp3 expired
    assert.deepEqual(
      countOps(() => reg.release({
        resource_id: toRelease.resource_id, lease_id: toRelease.lease_id, owner_id: toRelease.owner_id,
      })),
      { appends: 1, renames: 0, mkdirs: 0 },
    );
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('acquire reaps expired entries in memory when maxEntries is reached before throwing LEASE_CAPACITY', () => {
  let now = 70_000;
  const reg = new LeaseRegistry({ maxEntries: 2, now: () => now });
  reg.acquire({ resource_id: 'job:cap1', owner_id: 'agent:a', ttl_ms: 50 });
  reg.acquire({ resource_id: 'job:cap2', owner_id: 'agent:a', ttl_ms: 500 });
  assert.throws(
    () => reg.acquire({ resource_id: 'job:cap3', owner_id: 'agent:b', ttl_ms: 500 }),
    (err) => err instanceof LeaseError && err.code === 'LEASE_CAPACITY',
  );
  now += 60; // job:cap1 expired
  const acquired = reg.acquire({ resource_id: 'job:cap3', owner_id: 'agent:b', ttl_ms: 500 });
  assert.equal(acquired.resource_id, 'job:cap3');
  assert.equal(reg.list().length, 2);
});
