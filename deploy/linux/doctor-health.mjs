#!/usr/bin/env node
import { getLocalIdentity } from '../../packages/jobs/src/identity.js';
import { runtimeHealthSnapshot } from '../../packages/jobs/src/runtime-health.js';

const requireNative = process.argv.includes('--require-native');
const allowLost = process.argv.includes('--allow-lost');
const offline = process.argv.includes('--offline');

function localHealth() {
  const runtime = runtimeHealthSnapshot({
    deviceId: process.env.COMMANDER_DEVICE_ID || getLocalIdentity().device_id,
    persistDir: process.env.COMMANDER_JOBS_DIR || null,
    nativeCommanderdPath: process.env.COMMANDER_COMMANDERD_BIN || null,
  });
  return { ok: runtime.ok, runtime };
}

function printAndGate(health, source) {
  const runtime = health.runtime || {};
  const lost = Number(runtime.runtime?.jobs_lost || 0) + Number(runtime.runtime?.tasks_lost || 0);
  const reasons = Array.isArray(runtime.degraded_reasons) ? runtime.degraded_reasons.join(',') : '';
  console.log(`health_source=${source}`);
  console.log(`runtime_status=${runtime.status || 'unknown'}`);
  console.log(`execution_mode=${runtime.execution_mode || 'unknown'}`);
  console.log(`native_configured=${Boolean(runtime.native?.configured)}`);
  console.log(`native_available=${Boolean(runtime.native?.available)}`);
  console.log(`persistence_configured=${Boolean(runtime.persistence?.configured)}`);
  console.log(`runtime_ledger=${runtime.persistence?.runtime_ledger || 'unknown'}`);
  console.log(`native_run_ledger=${runtime.persistence?.native_run_ledger || 'unknown'}`);
  console.log(`native_task_ledger=${runtime.persistence?.native_task_ledger || 'unknown'}`);
  console.log(`jobs_running=${Number(runtime.runtime?.jobs_running || 0)}`);
  console.log(`jobs_lost=${Number(runtime.runtime?.jobs_lost || 0)}`);
  console.log(`tasks_running=${Number(runtime.runtime?.tasks_running || 0)}`);
  console.log(`tasks_lost=${Number(runtime.runtime?.tasks_lost || 0)}`);
  console.log(`degraded_reasons=${reasons}`);
  let fail = health.ok === false || runtime.status === 'unhealthy';
  if (requireNative && runtime.execution_mode !== 'native') fail = true;
  if (requireNative && !allowLost && lost > 0) fail = true;
  if (fail) {
    console.error('FAIL cutover_health=not_ready');
    process.exit(1);
  }
}

let health;
if (offline) {
  health = localHealth();
  printAndGate(health, 'offline');
} else {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  try {
    health = JSON.parse(raw);
  } catch {
    console.error('FAIL health_json=invalid');
    process.exit(1);
  }
  printAndGate(health, 'gateway');
}
