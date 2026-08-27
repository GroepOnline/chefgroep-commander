#!/usr/bin/env node
let raw = '';
for await (const chunk of process.stdin) raw += chunk;
let health;
try { health = JSON.parse(raw); } catch { console.error('FAIL health_json=invalid'); process.exit(1); }
const runtime = health.runtime || {};
const requireNative = process.argv.includes('--require-native');
const allowLost = process.argv.includes('--allow-lost');
const lost = Number(runtime.runtime?.jobs_lost || 0) + Number(runtime.runtime?.tasks_lost || 0);
const reasons = Array.isArray(runtime.degraded_reasons) ? runtime.degraded_reasons.join(',') : '';
console.log(`runtime_status=${runtime.status || 'unknown'}`);
console.log(`execution_mode=${runtime.execution_mode || 'unknown'}`);
console.log(`native_configured=${Boolean(runtime.native?.configured)}`);
console.log(`native_available=${Boolean(runtime.native?.available)}`);
console.log(`persistence_configured=${Boolean(runtime.persistence?.configured)}`);
console.log(`runtime_ledger=${runtime.persistence?.runtime_ledger || 'unknown'}`);
console.log(`native_task_ledger=${runtime.persistence?.native_task_ledger || 'unknown'}`);
console.log(`jobs_running=${Number(runtime.runtime?.jobs_running || 0)}`);
console.log(`jobs_lost=${Number(runtime.runtime?.jobs_lost || 0)}`);
console.log(`tasks_running=${Number(runtime.runtime?.tasks_running || 0)}`);
console.log(`tasks_lost=${Number(runtime.runtime?.tasks_lost || 0)}`);
console.log(`degraded_reasons=${reasons}`);
let fail = health.ok === false || runtime.status === 'unhealthy';
if (requireNative && runtime.execution_mode !== 'native') fail = true;
if (requireNative && !allowLost && lost > 0) fail = true;
if (fail) { console.error('FAIL cutover_health=not_ready'); process.exit(1); }
