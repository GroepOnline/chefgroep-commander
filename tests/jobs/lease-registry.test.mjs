import assert from 'node:assert/strict';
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
