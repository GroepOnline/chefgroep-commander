import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

function run(runtime, args = []) {
  const health = { ok: runtime.status !== 'unhealthy', runtime };
  return spawnSync(process.execPath, ['deploy/linux/doctor-health.mjs', ...args], {
    input: JSON.stringify(health), encoding: 'utf8',
  });
}

function snapshot({ status = 'healthy', mode = 'native', jobsLost = 0, tasksLost = 0 } = {}) {
  return {
    status, execution_mode: mode,
    native: { configured: mode === 'native', available: mode === 'native' },
    persistence: { configured: true, runtime_ledger: 'ok', native_task_ledger: 'empty' },
    runtime: { jobs_running: 0, jobs_lost: jobsLost, tasks_running: 0, tasks_lost: tasksLost },
    degraded_reasons: jobsLost + tasksLost ? ['lost_runtime_records'] : [],
  };
}

test('ordinary doctor permits visible compatibility degradation', () => {
  const result = run(snapshot({ status: 'degraded', mode: 'compatibility' }));
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /runtime_status=degraded/);
  assert.match(result.stdout, /execution_mode=compatibility/);
});

test('cutover doctor requires native mode', () => {
  const result = run(snapshot({ status: 'degraded', mode: 'compatibility' }), ['--require-native']);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /cutover_health=not_ready/);
});

test('cutover doctor rejects lost records unless explicitly acknowledged', () => {
  const strict = run(snapshot({ status: 'degraded', jobsLost: 1 }), ['--require-native']);
  assert.equal(strict.status, 1);
  const acknowledged = run(snapshot({ status: 'degraded', jobsLost: 1 }), ['--require-native', '--allow-lost']);
  assert.equal(acknowledged.status, 0, acknowledged.stderr);
});

test('unhealthy runtime fails even outside cutover mode', () => {
  const result = run(snapshot({ status: 'unhealthy' }));
  assert.equal(result.status, 1);
});
