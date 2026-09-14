import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  PlacementError,
  PlacementResolver,
  TargetInventory,
  TargetLeaseError,
  TargetLeaseTable,
  intersectCapabilities,
} from '../../packages/targets/src/index.js';

const START_MS = 1_700_000_000_000;

const POLICY_CAPABILITIES = [
  'process.exec:trusted',
  'process.exec:sandboxed',
  'fs.read:/srv/**',
  'fs.write:/srv/**',
  'fs.read:/workspace/**',
  'fs.write:/workspace/**',
];

function clock(start = START_MS) {
  const state = { ms: start };
  return { state, now: () => state.ms, advance: (delta) => { state.ms += delta; } };
}

function persistentDevice(overrides = {}) {
  return {
    target_id: `device:${overrides.device_id ?? 'build-01'}`,
    placement_class: 'persistent',
    device_id: 'build-01',
    os: 'linux',
    isolation: 'isolated',
    memory_mb: 8192,
    state: 'ready',
    capabilities: ['process.exec:trusted', 'fs.read:/srv/**', 'fs.write:/srv/**'],
    capability_state: 'fresh',
    capabilities_observed_at_ms: START_MS,
    ...overrides,
  };
}

function sandbox(overrides = {}) {
  return {
    target_id: 'pool:sandbox-a',
    placement_class: 'ephemeral',
    provider: 'daytona',
    profile: 'ci',
    os: 'linux',
    isolation: 'vm',
    memory_mb: 16384,
    state: 'ready',
    capabilities: ['process.exec:sandboxed', 'fs.read:/workspace/**', 'fs.write:/workspace/**'],
    capability_state: 'fresh',
    capabilities_observed_at_ms: START_MS,
    ...overrides,
  };
}

function warmWorker(overrides = {}) {
  return sandbox({
    target_id: 'pool:warm-a',
    placement_class: 'warm',
    profile: 'agent-code',
    isolation: 'isolated',
    memory_mb: 8192,
    ...overrides,
  });
}

function resolver({ targets, ...options } = {}) {
  const time = options.time ?? clock();
  return {
    time,
    resolver: new PlacementResolver({
      inventory: new TargetInventory(targets),
      now: time.now,
      ...options,
    }),
  };
}

function request(overrides = {}) {
  return {
    request_id: 'req-1',
    holder_id: 'holder-a',
    capabilities: POLICY_CAPABILITIES,
    ...overrides,
  };
}

function poolRequest(overrides = {}) {
  return request({ os: 'linux', isolation: 'isolated', min_memory_mb: 8192, ...overrides });
}

function placementError(fn) {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof PlacementError, `expected PlacementError, got ${error}`);
    return error;
  }
  return assert.fail('expected the placement to fail closed');
}

test('explicit device_id resolves that device and never substitutes a pool worker', () => {
  const { resolver: placement } = resolver({ targets: [persistentDevice(), sandbox()] });
  const decision = placement.resolve(request({ device_id: 'build-01' }));
  assert.equal(decision.mode, 'explicit');
  assert.equal(decision.target_id, 'device:build-01');
  assert.equal(decision.device_id, 'build-01');
  assert.equal(decision.provider, null);
  assert.equal(decision.placement_class, 'persistent');
  assert.equal(decision.lease.holder_id, 'holder-a');
});

test('an ineligible explicit device fails closed instead of falling back to a sandbox', () => {
  const { resolver: placement } = resolver({ targets: [persistentDevice({ state: 'draining' }), sandbox()] });
  const error = placementError(() => placement.resolve(request({ device_id: 'build-01' })));
  assert.equal(error.code, 'PLACEMENT_DEVICE_INELIGIBLE');
  assert.equal(error.reason, 'state_draining');
  assert.deepEqual(placement.leases.list(), []);
});

test('an unknown explicit device does not fall through to requirement placement', () => {
  const { resolver: placement } = resolver({ targets: [persistentDevice(), sandbox()] });
  const error = placementError(() => placement.resolve(request({ device_id: 'build-99' })));
  assert.equal(error.code, 'PLACEMENT_UNKNOWN_DEVICE');
  assert.equal(error.reason, 'unknown_device');
});

test('device_id combined with placement requirements is rejected as ambiguous', () => {
  const { resolver: placement } = resolver({ targets: [persistentDevice(), sandbox()] });
  const error = placementError(() =>
    placement.resolve(request({ device_id: 'build-01', os: 'linux', min_memory_mb: 65536 })),
  );
  assert.equal(error.code, 'PLACEMENT_REQUEST_AMBIGUOUS');
  assert.match(error.message, /min_memory_mb/);
});

test('a caller can request linux + isolated + >=8GB without naming a provider or a host', () => {
  const { resolver: placement } = resolver({ targets: [persistentDevice(), sandbox()] });
  const decision = placement.resolve(poolRequest());
  assert.equal(decision.mode, 'requirements');
  assert.equal(decision.os, 'linux');
  assert.ok(['isolated', 'vm'].includes(decision.isolation));
  assert.ok(decision.memory_mb >= 8192);
  assert.equal(decision.evaluation.considered, 2);
});

test('requirement placement prefers an existing persistent target over provisioning new compute', () => {
  const { resolver: placement } = resolver({ targets: [sandbox(), persistentDevice()] });
  const decision = placement.resolve(poolRequest());
  assert.equal(decision.placement_class, 'persistent');
  assert.equal(decision.target_id, 'device:build-01');
});

test('an ephemeral lifecycle excludes persistent devices and keeps the inventory provider', () => {
  const { resolver: placement } = resolver({ targets: [persistentDevice(), sandbox({ provider: 'chefgroep' })] });
  const decision = placement.resolve(poolRequest({ lifecycle: 'ephemeral' }));
  assert.equal(decision.placement_class, 'ephemeral');
  assert.equal(decision.provider, 'chefgroep');
  assert.equal(decision.profile, 'ci');
  assert.equal(decision.device_id, null);
});

test('placement never invents a provider when the inventory holds no provisioned target', () => {
  const { resolver: placement } = resolver({ targets: [persistentDevice()] });
  const error = placementError(() => placement.resolve(poolRequest({ lifecycle: 'ephemeral' })));
  assert.equal(error.code, 'PLACEMENT_NO_CANDIDATE');
  assert.deepEqual(error.evaluation, { considered: 1, rejected: { lifecycle_mismatch: 1 } });
});

test('warm workers stay out of placement until warm pools are explicitly enabled', () => {
  const targets = [warmWorker()];
  const closed = resolver({ targets }).resolver;
  const error = placementError(() => closed.resolve(poolRequest()));
  assert.deepEqual(error.evaluation.rejected, { warm_pool_disabled: 1 });

  const opened = resolver({ targets, allowWarmPool: true }).resolver;
  const decision = opened.resolve(poolRequest());
  assert.equal(decision.placement_class, 'warm');
  assert.equal(decision.lifecycle, 'ephemeral');
});

test('isolation is an ordered floor, not an equality match', () => {
  const shared = resolver({ targets: [persistentDevice({ isolation: 'shared' })] }).resolver;
  assert.deepEqual(
    placementError(() => shared.resolve(poolRequest())).evaluation.rejected,
    { isolation_insufficient: 1 },
  );

  const stronger = resolver({ targets: [sandbox()] }).resolver;
  assert.equal(stronger.resolve(poolRequest()).isolation, 'vm');
});

test('placement takes the smallest target that still satisfies the memory floor', () => {
  const { resolver: placement } = resolver({
    targets: [
      persistentDevice({ device_id: 'build-big', target_id: 'device:build-big', memory_mb: 65536 }),
      persistentDevice({ device_id: 'build-fit', target_id: 'device:build-fit', memory_mb: 16384 }),
    ],
  });
  assert.equal(placement.resolve(poolRequest({ min_memory_mb: 16384 })).target_id, 'device:build-fit');
});

test('two resolvers sharing a lease table cannot double-lease an exclusive worker', () => {
  const time = clock();
  const targets = [persistentDevice()];
  const leases = new TargetLeaseTable({ now: time.now });
  const first = new PlacementResolver({ inventory: new TargetInventory(targets), leases, now: time.now });
  const second = new PlacementResolver({ inventory: new TargetInventory(targets), leases, now: time.now });

  const decision = first.resolve(poolRequest({ holder_id: 'holder-a' }));
  assert.equal(decision.exclusive, true);
  const error = placementError(() => second.resolve(poolRequest({ request_id: 'req-2', holder_id: 'holder-b' })));
  assert.equal(error.code, 'PLACEMENT_NO_CANDIDATE');
  assert.deepEqual(error.evaluation.rejected, { at_capacity: 1 });
  assert.equal(leases.activeFor('device:build-01'), 1);
});

test('an already leased explicit device reports the conflict instead of being re-placed', () => {
  const { resolver: placement } = resolver({ targets: [persistentDevice(), sandbox()] });
  placement.resolve(request({ device_id: 'build-01', holder_id: 'holder-a' }));
  const error = placementError(() =>
    placement.resolve(request({ request_id: 'req-2', device_id: 'build-01', holder_id: 'holder-b' })),
  );
  assert.equal(error.code, 'PLACEMENT_LEASE_CONFLICT');
  assert.equal(error.reason, 'at_capacity');
});

test('an expired lease returns the exclusive worker to the pool', () => {
  const { resolver: placement, time } = resolver({ targets: [persistentDevice()] });
  placement.resolve(poolRequest({ ttl_ms: 30_000, holder_id: 'holder-a' }));
  time.advance(30_001);
  const decision = placement.resolve(poolRequest({ request_id: 'req-2', holder_id: 'holder-b' }));
  assert.equal(decision.target_id, 'device:build-01');
  assert.equal(decision.lease.holder_id, 'holder-b');
});

test('the same holder re-resolving keeps one lease rather than stacking leases', () => {
  const { resolver: placement } = resolver({ targets: [persistentDevice()] });
  const first = placement.resolve(poolRequest());
  const second = placement.resolve(poolRequest({ request_id: 'req-2' }));
  assert.equal(second.lease.lease_id, first.lease.lease_id);
  assert.equal(placement.leases.list().length, 1);
});

test('release is idempotent and frees the worker exactly once', () => {
  const { resolver: placement } = resolver({ targets: [persistentDevice()] });
  const { lease } = placement.resolve(poolRequest({ holder_id: 'holder-a' }));

  const released = placement.release({ lease_id: lease.lease_id, holder_id: 'holder-a' });
  assert.equal(released.released, true);
  assert.equal(released.lease.lease_id, lease.lease_id);

  const again = placement.release({ lease_id: lease.lease_id, holder_id: 'holder-a' });
  assert.deepEqual(again, { released: false, lease: null });
  assert.equal(placement.leases.activeFor('device:build-01'), 0);
  assert.equal(placement.resolve(poolRequest({ request_id: 'req-2', holder_id: 'holder-b' })).target_id, 'device:build-01');
});

test('release refuses a holder that does not own the lease', () => {
  const { resolver: placement } = resolver({ targets: [persistentDevice()] });
  const { lease } = placement.resolve(poolRequest({ holder_id: 'holder-a' }));
  assert.throws(
    () => placement.release({ lease_id: lease.lease_id, holder_id: 'holder-b' }),
    (error) => error instanceof TargetLeaseError && error.code === 'LEASE_HOLDER_MISMATCH',
  );
  assert.equal(placement.leases.activeFor('device:build-01'), 1);
});

test('non-exclusive targets honour their declared concurrency and then fail closed', () => {
  const targets = [persistentDevice({ exclusive: false, concurrency: 2 })];
  const { resolver: placement } = resolver({ targets });
  placement.resolve(poolRequest({ holder_id: 'holder-a' }));
  placement.resolve(poolRequest({ request_id: 'req-2', holder_id: 'holder-b' }));
  const error = placementError(() => placement.resolve(poolRequest({ request_id: 'req-3', holder_id: 'holder-c' })));
  assert.deepEqual(error.evaluation.rejected, { at_capacity: 1 });
});

test('renew extends a held lease but fails closed once capability state goes stale', () => {
  const time = clock();
  const targets = [persistentDevice()];
  const placement = new PlacementResolver({
    inventory: { list: () => targets },
    now: time.now,
    capabilityMaxAgeMs: 60_000,
  });
  const { lease } = placement.resolve(poolRequest({ ttl_ms: 30_000 }));

  time.advance(10_000);
  const renewed = placement.renew({ lease_id: lease.lease_id, holder_id: 'holder-a', ttl_ms: 30_000 });
  assert.equal(renewed.revision, 2);
  assert.equal(renewed.expires_at_ms, time.state.ms + 30_000);

  targets[0] = persistentDevice({ capability_state: 'stale' });
  const error = placementError(() => placement.renew({ lease_id: lease.lease_id, holder_id: 'holder-a' }));
  assert.equal(error.code, 'PLACEMENT_TARGET_INELIGIBLE');
  assert.equal(error.reason, 'capability_state_stale');
});

test('renew rejects an invalid holder_id as PlacementError rather than leaking TargetLeaseError', () => {
  const { resolver: placement } = resolver({ targets: [persistentDevice()] });
  const { lease } = placement.resolve(poolRequest({ holder_id: 'holder-a' }));
  for (const holder_id of [undefined, '', '???']) {
    const error = placementError(() => placement.renew({ lease_id: lease.lease_id, holder_id }));
    assert.equal(error.code, 'PLACEMENT_INVALID');
    assert.match(error.message, /holder_id/);
  }
  assert.equal(placement.leases.activeFor('device:build-01'), 1);
});

for (const [name, changes, reason] of [
  ['required capability revoked', { capabilities: ['fs.read:/srv/**'] }, 'missing_capability'],
  ['all shared capabilities revoked', { capabilities: [] }, 'no_shared_capabilities'],
  ['isolation downgraded', { isolation: 'shared' }, 'isolation_insufficient'],
  ['memory reduced', { memory_mb: 4096 }, 'memory_insufficient'],
  ['operating system changed', { os: 'windows' }, 'os_mismatch'],
  ['architecture changed', { arch: 'arm64' }, 'arch_mismatch'],
  ['lifecycle changed', { placement_class: 'ephemeral', device_id: null, provider: 'chefgroep' }, 'lifecycle_mismatch'],
]) {
  test(`renew preserves the lease when original placement requirements fail: ${name}`, () => {
    const time = clock();
    const targets = [persistentDevice({ arch: 'x64' })];
    const placement = new PlacementResolver({ inventory: { list: () => targets }, now: time.now });
    const { lease } = placement.resolve(poolRequest({
      arch: 'x64',
      lifecycle: 'persistent',
      required_capabilities: ['fs.write:/srv/**'],
      ttl_ms: 30_000,
    }));

    time.advance(10_000);
    targets[0] = { ...targets[0], ...changes, capabilities_observed_at_ms: time.state.ms };
    const error = placementError(() => placement.renew({
      lease_id: lease.lease_id,
      holder_id: 'holder-a',
      ttl_ms: 60_000,
    }));
    assert.equal(error.code, 'PLACEMENT_TARGET_INELIGIBLE');
    assert.equal(error.reason, reason);
    assert.deepEqual(placement.leases.get(lease.lease_id), lease);
  });
}

test('renew uses the original request across resolvers and same-holder retries', () => {
  const time = clock();
  const targets = [persistentDevice()];
  const leases = new TargetLeaseTable({ now: time.now });
  const inventory = { list: () => targets };
  const first = new PlacementResolver({ inventory, leases, now: time.now });
  const second = new PlacementResolver({ inventory, leases, now: time.now });
  const original = poolRequest({ required_capabilities: ['fs.write:/srv/**'], ttl_ms: 30_000 });
  const { lease } = first.resolve(original);
  original.required_capabilities.length = 0;
  original.isolation = 'shared';
  time.advance(10_000);
  const renewed = second.renew({ lease_id: lease.lease_id, holder_id: 'holder-a', ttl_ms: 30_000 });
  assert.equal(renewed.revision, 2);
  assert.equal(renewed.expires_at_ms, START_MS + 40_000);

  targets[0] = persistentDevice({ capabilities: ['fs.read:/srv/**'] });
  const retry = second.resolve(poolRequest({ request_id: 'req-2' }));
  assert.equal(retry.lease.lease_id, lease.lease_id);
  const error = placementError(() => second.renew({ lease_id: lease.lease_id, holder_id: 'holder-a' }));
  assert.equal(error.code, 'PLACEMENT_TARGET_INELIGIBLE');
  assert.equal(error.reason, 'missing_capability');
  assert.deepEqual(leases.get(lease.lease_id), renewed);
});

test('renew never substitutes another device under the same target id', () => {
  const time = clock();
  const targets = [persistentDevice()];
  const placement = new PlacementResolver({ inventory: { list: () => targets }, now: time.now });
  const { lease } = placement.resolve(request({ device_id: 'build-01' }));
  targets[0] = { ...targets[0], device_id: 'build-02' };
  const error = placementError(() => placement.renew({ lease_id: lease.lease_id, holder_id: 'holder-a' }));
  assert.equal(error.code, 'PLACEMENT_TARGET_INELIGIBLE');
  assert.equal(error.reason, 'device_mismatch');
  assert.deepEqual(placement.leases.get(lease.lease_id), lease);
});

test('renew fails closed for a lease acquired without placement requirements', () => {
  const { resolver: placement } = resolver({ targets: [persistentDevice()] });
  const lease = placement.leases.acquire({ target_id: 'device:build-01', holder_id: 'holder-a' });
  const error = placementError(() => placement.renew({ lease_id: lease.lease_id, holder_id: 'holder-a' }));
  assert.equal(error.code, 'PLACEMENT_LEASE_UNBOUND');
  assert.equal(error.reason, 'unknown_placement');
  assert.deepEqual(placement.leases.get(lease.lease_id), lease);
});

test('capability intersection is a pure, order-independent function of both sets', () => {
  const policy = ['fs.read:/srv/**', 'process.exec:trusted', 'process.exec:trusted'];
  const target = ['process.exec:trusted', 'network.egress:none', 'fs.read:/srv/**'];
  const effective = intersectCapabilities(policy, target);
  assert.deepEqual(effective, ['fs.read:/srv/**', 'process.exec:trusted']);
  assert.deepEqual(intersectCapabilities([...policy].reverse(), [...target].reverse()), effective);
  assert.deepEqual(policy, ['fs.read:/srv/**', 'process.exec:trusted', 'process.exec:trusted']);
  assert.throws(() => intersectCapabilities(policy, 'process.exec:trusted'), PlacementError);
});

test('one policy grant yields readonly rights on production and broader rights in a sandbox', () => {
  const readonlyProduction = persistentDevice({
    capabilities: ['fs.read:/srv/**', 'process.exec:trusted'],
  });
  const { resolver: placement } = resolver({ targets: [readonlyProduction, sandbox()] });

  const production = placement.resolve(request({ device_id: 'build-01' }));
  assert.deepEqual(production.effective_capabilities, ['fs.read:/srv/**', 'process.exec:trusted']);

  const sandboxed = placement.resolve(poolRequest({ request_id: 'req-2', lifecycle: 'ephemeral' }));
  assert.deepEqual(sandboxed.effective_capabilities, [
    'fs.read:/workspace/**',
    'fs.write:/workspace/**',
    'process.exec:sandboxed',
  ]);
});

test('required capabilities outside the intersection reject the target', () => {
  const { resolver: placement } = resolver({ targets: [persistentDevice()] });
  const error = placementError(() =>
    placement.resolve(poolRequest({ required_capabilities: ['screen.capture'] })),
  );
  assert.deepEqual(error.evaluation.rejected, { missing_capability: 1 });

  const disjoint = resolver({ targets: [persistentDevice()] }).resolver;
  assert.deepEqual(
    placementError(() => disjoint.resolve(poolRequest({ capabilities: ['screen.capture'] }))).evaluation.rejected,
    { no_shared_capabilities: 1 },
  );
});

test('unknown, undeclared and aged-out capability state all fail closed', () => {
  const time = clock();
  for (const [record, expected] of [
    [persistentDevice({ capability_state: 'unknown' }), 'capability_state_unknown'],
    [persistentDevice({ capability_state: 'stale' }), 'capability_state_stale'],
    [persistentDevice({ capabilities_observed_at_ms: null }), 'capability_state_unknown'],
    [persistentDevice({ capabilities_observed_at_ms: START_MS + 1 }), 'capability_state_unknown'],
    [persistentDevice({ capabilities_observed_at_ms: START_MS - 600_000 }), 'capability_state_stale'],
  ]) {
    const placement = new PlacementResolver({ inventory: [record], now: time.now });
    assert.deepEqual(placementError(() => placement.resolve(poolRequest())).evaluation.rejected, { [expected]: 1 });
  }
});

test('capability state defaults to unknown when the inventory entry does not declare it', () => {
  const record = persistentDevice();
  delete record.capability_state;
  const placement = new PlacementResolver({ inventory: [record], now: clock().now });
  assert.deepEqual(
    placementError(() => placement.resolve(poolRequest())).evaluation.rejected,
    { capability_state_unknown: 1 },
  );
});

test('targets that are not ready fail closed', () => {
  for (const state of ['draining', 'stopped', 'unknown']) {
    const placement = new PlacementResolver({ inventory: [persistentDevice({ state })], now: clock().now });
    assert.deepEqual(placementError(() => placement.resolve(poolRequest())).evaluation.rejected, {
      [`state_${state}`]: 1,
    });
  }
});

test('inventory keeps existing devices and provisioned compute structurally distinct', () => {
  assert.throws(
    () => new TargetInventory([persistentDevice({ provider: 'daytona' })]),
    /persistent targets require a device_id and are not provider-provisioned/,
  );
  assert.throws(
    () => new TargetInventory([sandbox({ device_id: 'build-01' })]),
    /ephemeral targets require a provider and must not claim a device_id/,
  );
  assert.throws(
    () => new TargetInventory([persistentDevice({ exclusive: true, concurrency: 4 })]),
    /exclusive targets cannot declare concurrency above 1/,
  );
});

test('placement adds no gateway tool surface', () => {
  const gatewaySrc = path.resolve(fileURLToPath(new URL('../../packages/gateway/src', import.meta.url)));
  const sources = fs
    .readdirSync(gatewaySrc, { withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => fs.readFileSync(path.join(gatewaySrc, entry.name), 'utf8'))
    .join('\n');
  for (const symbol of ['placement', 'PlacementResolver', 'target.resolve']) {
    assert.equal(sources.includes(symbol), false, `gateway references placement symbol ${symbol}`);
  }
});
