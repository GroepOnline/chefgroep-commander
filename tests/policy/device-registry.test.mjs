import assert from 'node:assert/strict';
import test from 'node:test';
import * as policy from '../../packages/policy/src/index.js';

test('device registry checks one explicit device without exposing placement selection', () => {
  assert.equal(typeof policy.DeviceRegistry, 'function');
  const registry = new policy.DeviceRegistry({
    devices: [
      {
        device_id: 'dev_build',
        lifecycle: 'active',
        health: 'healthy',
        capabilities: ['process.exec:trusted', 'fs.write:/srv/commander'],
      },
    ],
  });
  assert.equal(typeof registry.select, 'undefined');
  assert.deepEqual(
    registry.check('dev_build', { requiredCapabilities: ['process.exec:trusted'] }),
    { eligible: true, reason: 'eligible', device: registry.get('dev_build') }
  );
});

test('device registry excludes lifecycle, host and capability-ineligible explicit devices', () => {
  const registry = new policy.DeviceRegistry({
    devices: [
      {
        device_id: 'dev_old',
        lifecycle: 'retired',
        health: 'healthy',
        capabilities: ['process.exec:trusted'],
      },
      {
        device_id: 'dev_offline',
        lifecycle: 'active',
        health: 'offline',
        capabilities: ['process.exec:trusted'],
      },
      { device_id: 'dev_noexec', lifecycle: 'active', health: 'healthy', capabilities: [] },
    ],
  });
  assert.equal(
    registry.check('dev_old', { requiredCapabilities: ['process.exec'] }).reason,
    'lifecycle_retired'
  );
  assert.equal(
    registry.check('dev_offline', { requiredCapabilities: ['process.exec'] }).reason,
    'host_offline'
  );
  assert.equal(
    registry.check('dev_noexec', { requiredCapabilities: ['process.exec'] }).reason,
    'missing_capability:process.exec'
  );
});

test('device registry distinguishes host health from Commander HTTP adapter health', () => {
  const registry = new policy.DeviceRegistry({
    devices: [
      {
        device_id: 'dev_remote',
        lifecycle: 'active',
        health: 'healthy',
        capabilities: ['process.exec:trusted'],
        adapters: { 'commander-http': { health: 'offline', credential_state: 'valid' } },
      },
    ],
  });
  assert.equal(
    registry.check('dev_remote', {
      adapter: 'commander-http',
      requiredCapabilities: ['process.exec'],
    }).reason,
    'adapter_offline'
  );
});

test('device inventory parser is optional but fail-closes malformed adapter state', () => {
  assert.equal(policy.parseDeviceInventory(''), null);
  const registry = policy.parseDeviceInventory(
    JSON.stringify({
      devices: [
        {
          device_id: 'dev_build',
          lifecycle: 'active',
          health: 'healthy',
          adapters: { 'commander-http': { health: 'healthy', credential_state: 'valid' } },
        },
      ],
    })
  );
  assert.equal(registry.get('dev_build').adapters['commander-http'].credential_state, 'valid');
  assert.throws(
    () =>
      policy.parseDeviceInventory(
        JSON.stringify([
          {
            device_id: 'dev_bad',
            adapters: { 'commander-http': { health: 'healthy', credential_state: 'forever' } },
          },
        ])
      ),
    /invalid adapter credential state/
  );
});

test('assertEligible reports lifecycle and adapter health as separate fail-closed inputs', () => {
  const registry = new policy.DeviceRegistry({
    devices: [
      {
        device_id: 'dev_maint',
        lifecycle: 'maintenance',
        health: 'healthy',
        adapters: { 'commander-http': { health: 'healthy', credential_state: 'valid' } },
      },
      {
        device_id: 'dev_agent_down',
        lifecycle: 'active',
        health: 'healthy',
        adapters: { 'commander-http': { health: 'offline', credential_state: 'valid' } },
      },
    ],
  });
  assert.throws(
    () => registry.assertEligible('dev_maint', { adapter: 'commander-http' }),
    /lifecycle_maintenance/
  );
  assert.throws(
    () => registry.assertEligible('dev_agent_down', { adapter: 'commander-http' }),
    /adapter_offline/
  );
});

test('device inventory rejects placement-only fields and coerced runtime shapes', () => {
  for (const device of [
    { device_id: 'dev_roles', roles: ['build'] },
    { device_id: 'dev_priority', priority: 10 },
    { device_id: 'dev_roots', allowed_roots: ['/srv'] },
  ]) {
    assert.throws(
      () => new policy.DeviceRegistry({ devices: [device] }),
      /unsupported device field/
    );
  }
  for (const device of [
    { device_id: 'dev_bad_caps', capabilities: 'process.exec' },
    { device_id: 'dev_bad_adapters', adapters: [] },
  ]) {
    assert.throws(
      () => new policy.DeviceRegistry({ devices: [device] }),
      /device (capabilities|adapters)/
    );
  }
});

test('device registry rejects a non-array requiredCapabilities query', () => {
  const registry = new policy.DeviceRegistry({
    devices: [{ device_id: 'dev_build', lifecycle: 'active', health: 'healthy' }],
  });
  assert.throws(
    () => registry.check('dev_build', { requiredCapabilities: 'process.exec' }),
    /requiredCapabilities must be an array/
  );
});

test('device inventory rejects coerced device ids and unsafe adapter names', () => {
  assert.throws(
    () => new policy.DeviceRegistry({ devices: [{ device_id: 42 }] }),
    /device_id must be a non-empty string/
  );
  assert.throws(
    () =>
      policy.parseDeviceInventory(
        '{"devices":[{"device_id":"dev_build","adapters":{"__proto__":{"health":"healthy","credential_state":"valid"}}}]}'
      ),
    /invalid adapter name/
  );
});
