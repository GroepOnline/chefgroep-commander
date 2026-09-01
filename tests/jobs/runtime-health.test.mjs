import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { runtimeHealthSnapshot } from '../../packages/jobs/src/runtime-health.js';

async function fixture() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-health-'));
  const binary = path.join(dir, 'commanderd-secret-name');
  await fs.writeFile(binary, '#!/bin/sh\necho \"usage: commanderd <command>\" >&2\nexit 2\n', { mode: 0o700 });
  return { dir, binary };
}

function ledger(device_id, overrides = {}) {
  return { schema_version: 1, device_id, sessions: [], jobs: [], tasks: [], ...overrides };
}

function job(overrides = {}) {
  return {
    job_id: 'j', session_id: 's', pid: null, pgid: null, state: 'running', exit_code: null,
    signal: null, runtime_owner: null, reason: null, updated_at_ms: 1, ...overrides,
  };
}

function task(overrides = {}) {
  return {
    task_id: 't', session_id: 's', job_id: null, agent_type: null, cwd: null,
    state: 'running', reason: null, updated_at_ms: 1, ...overrides,
  };
}

test('compatibility mode is visible but remains service-healthy', () => {
  const health = runtimeHealthSnapshot({ deviceId: 'dev-health' });
  assert.equal(health.status, 'degraded');
  assert.equal(health.ok, true);
  assert.equal(health.execution_mode, 'compatibility');
  assert.deepEqual(health.degraded_reasons, ['native_execution_not_configured', 'runtime_persistence_disabled']);
});

test('native executable plus valid persistence is healthy and path-free', async () => {
  const { dir, binary } = await fixture();
  try {
    await fs.writeFile(path.join(dir, 'runtime.json'), JSON.stringify(ledger('dev-health')));
    const health = runtimeHealthSnapshot({ deviceId: 'dev-health', persistDir: dir, nativeCommanderdPath: binary });
    assert.equal(health.status, 'healthy');
    assert.equal(health.execution_mode, 'native');
    assert.equal(health.native.available, true);
    assert.equal(JSON.stringify(health).includes(binary), false);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('present executable that cannot start fails native health closed', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-health-loader-'));
  const binary = path.join(dir, 'commanderd-loader-fail');
  try {
    await fs.writeFile(binary, '#!/bin/sh\necho \"libc.so.6: version GLIBC_2.39 not found\" >&2\nexit 1\n', { mode: 0o700 });
    await fs.writeFile(path.join(dir, 'runtime.json'), JSON.stringify(ledger('dev-health')));
    const health = runtimeHealthSnapshot({ deviceId: 'dev-health', persistDir: dir, nativeCommanderdPath: binary });
    assert.equal(health.status, 'unhealthy');
    assert.equal(health.execution_mode, 'compatibility');
    assert.equal(health.native.available, false);
    assert.ok(health.degraded_reasons.includes('native_binary_unusable'));
    assert.equal(JSON.stringify(health).includes('GLIBC_2.39'), false);
    assert.equal(JSON.stringify(health).includes(binary), false);
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('native probe can be cached by gateway without re-executing the binary', async () => {
  const { dir, binary } = await fixture();
  try {
    await fs.writeFile(path.join(dir, 'runtime.json'), JSON.stringify(ledger('dev-health')));
    const health = runtimeHealthSnapshot({
      deviceId: 'dev-health', persistDir: dir, nativeCommanderdPath: binary,
      nativeProbe: { available: true, reason: null },
    });
    assert.equal(health.status, 'healthy');
    assert.equal(health.execution_mode, 'native');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('lost native runtime records make health degraded', async () => {
  const { dir, binary } = await fixture();
  try {
    await fs.writeFile(path.join(dir, 'runtime.json'), JSON.stringify(ledger('dev-health', {
      jobs: [job({ state: 'lost' })], tasks: [task({ state: 'lost' })],
    })));
    const health = runtimeHealthSnapshot({ deviceId: 'dev-health', persistDir: dir, nativeCommanderdPath: binary });
    assert.equal(health.status, 'degraded');
    assert.equal(health.runtime.jobs_lost, 1);
    assert.equal(health.runtime.tasks_lost, 1);
    assert.ok(health.degraded_reasons.includes('lost_runtime_records'));
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('Rust-incompatible session, job, and task records fail health closed', async () => {
  const { dir, binary } = await fixture();
  const invalidRecords = [
    { sessions: [{}] },
    { sessions: [{ session_id: 's', cwd: '/tmp', state: 'open', updated_at_ms: -1 }] },
    { jobs: [{ state: 'running' }] },
    { jobs: [job({ exit_code: 'not-an-int' })] },
    { jobs: [job({ pid: 2147483648 })] },
    { tasks: [{ state: 'running' }] },
    { tasks: [task({ job_id: 42 })] },
    { tasks: [task({ updated_at_ms: 1.5 })] },
  ];
  try {
    for (const records of invalidRecords) {
      await fs.writeFile(path.join(dir, 'runtime.json'), JSON.stringify(ledger('dev-health', records)));
      const health = runtimeHealthSnapshot({
        deviceId: 'dev-health', persistDir: dir, nativeCommanderdPath: binary,
      });
      assert.equal(health.status, 'unhealthy', JSON.stringify(records));
      assert.equal(health.persistence.runtime_ledger, 'invalid', JSON.stringify(records));
      assert.ok(health.degraded_reasons.includes('runtime_ledger_invalid'));
    }
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('corrupt or wrong-device ledgers fail health closed', async () => {
  const { dir, binary } = await fixture();
  try {
    await fs.writeFile(path.join(dir, 'runtime.json'), '{broken');
    let health = runtimeHealthSnapshot({ deviceId: 'dev-health', persistDir: dir, nativeCommanderdPath: binary });
    assert.equal(health.status, 'unhealthy');
    assert.equal(health.execution_mode, 'compatibility');
    assert.equal(health.persistence.runtime_ledger, 'corrupt');
    await fs.writeFile(path.join(dir, 'runtime.json'), JSON.stringify(ledger('dev-other')));
    health = runtimeHealthSnapshot({ deviceId: 'dev-health', persistDir: dir, nativeCommanderdPath: binary });
    assert.equal(health.status, 'unhealthy');
    assert.equal(health.persistence.runtime_ledger, 'wrong_device');
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('a ledger file containing JSON null fails health closed instead of crashing', async () => {
  const { dir, binary } = await fixture();
  try {
    await fs.writeFile(path.join(dir, 'runtime.json'), 'null');
    const health = runtimeHealthSnapshot({ deviceId: 'dev-health', persistDir: dir, nativeCommanderdPath: binary });
    assert.equal(health.status, 'unhealthy');
    assert.equal(health.persistence.runtime_ledger, 'invalid');
    assert.ok(health.degraded_reasons.includes('runtime_ledger_invalid'));
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('structurally incomplete or unsupported ledgers fail health closed', async () => {
  const { dir, binary } = await fixture();
  const invalidLedgers = [
    {},
    [],
    { schema_version: 2, device_id: 'dev-health', sessions: [], jobs: [], tasks: [] },
    { schema_version: 1, sessions: [], jobs: [], tasks: [] },
    { schema_version: 1, device_id: '', sessions: [], jobs: [], tasks: [] },
    { schema_version: 1, device_id: 'dev-health', jobs: [], tasks: [] },
    { schema_version: 1, device_id: 'dev-health', sessions: {}, jobs: [], tasks: [] },
    { schema_version: 1, device_id: 'dev-health', sessions: [], jobs: {}, tasks: [] },
    { schema_version: 1, device_id: 'dev-health', sessions: [], jobs: [], tasks: {} },
  ];
  try {
    for (const value of invalidLedgers) {
      await fs.writeFile(path.join(dir, 'runtime.json'), JSON.stringify(value));
      const health = runtimeHealthSnapshot({
        deviceId: 'dev-health', persistDir: dir, nativeCommanderdPath: binary,
      });
      assert.equal(health.status, 'unhealthy', JSON.stringify(value));
      assert.equal(health.execution_mode, 'compatibility', JSON.stringify(value));
      assert.equal(health.persistence.runtime_ledger, 'invalid', JSON.stringify(value));
      assert.ok(health.degraded_reasons.includes('runtime_ledger_invalid'));
    }
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('native run ledger contributes lost records and invalid state fails closed', async () => {
  const { dir, binary } = await fixture();
  try {
    await fs.writeFile(path.join(dir, 'runtime.json'), JSON.stringify(ledger('dev-health')));
    await fs.writeFile(path.join(dir, 'native-run-runtime.json'), JSON.stringify(ledger('dev-health', {
      jobs: [job({ job_id: 'native-run-lost', state: 'lost' })],
    })));
    let health = runtimeHealthSnapshot({ deviceId: 'dev-health', persistDir: dir, nativeCommanderdPath: binary });
    assert.equal(health.status, 'degraded');
    assert.equal(health.persistence.native_run_ledger, 'ok');
    assert.equal(health.runtime.jobs_lost, 1);
    assert.ok(health.degraded_reasons.includes('lost_runtime_records'));

    await fs.writeFile(path.join(dir, 'native-run-runtime.json'), JSON.stringify(ledger('dev-health', {
      jobs: [job({ job_id: 'native-run-weird', state: 'future_state' })],
    })));
    health = runtimeHealthSnapshot({ deviceId: 'dev-health', persistDir: dir, nativeCommanderdPath: binary });
    assert.equal(health.status, 'unhealthy');
    assert.equal(health.persistence.native_run_ledger, 'invalid');
    assert.ok(health.degraded_reasons.includes('runtime_ledger_invalid'));
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});

test('startup initialization failure is unhealthy and cannot claim native mode', async () => {
  const { dir, binary } = await fixture();
  try {
    await fs.writeFile(path.join(dir, 'runtime.json'), JSON.stringify(ledger('dev-health')));
    const health = runtimeHealthSnapshot({
      deviceId: 'dev-health', persistDir: dir, nativeCommanderdPath: binary, startupError: true,
    });
    assert.equal(health.status, 'unhealthy');
    assert.equal(health.execution_mode, 'compatibility');
    assert.ok(health.degraded_reasons.includes('runtime_initialization_failed'));
  } finally { await fs.rm(dir, { recursive: true, force: true }); }
});
