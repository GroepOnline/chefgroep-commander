import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { LEDGER_STATES, ledgerStructureError } from './runtime-ledger-schema.js';

function emptyCounts() {
  return Object.fromEntries(LEDGER_STATES.map((state) => [state, 0]));
}

function summarizeLedger(file, deviceId) {
  const counts = { jobs: emptyCounts(), tasks: emptyCounts() };
  if (!file || !fs.existsSync(file)) return { status: 'empty', present: false, counts };
  let value;
  try {
    value = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return { status: 'corrupt', present: true, counts };
  }
  const structure = ledgerStructureError(value, deviceId);
  if (structure) return { status: structure, present: true, counts };
  for (const [key, source] of [['jobs', value.jobs], ['tasks', value.tasks]]) {
    for (const item of source) {
      counts[key][item.state] += 1;
    }
  }
  return { status: 'ok', present: true, counts };
}

function executable(file) {
  if (!file) return false;
  try {
    fs.accessSync(file, fs.constants.X_OK);
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

export function probeNativeCommanderd(file, { timeoutMs = 2_000, spawn = spawnSync } = {}) {
  if (!executable(file)) return { available: false, reason: 'native_binary_unavailable' };
  let result;
  try {
    result = spawn(file, [], {
      encoding: 'utf8',
      timeout: timeoutMs,
      env: { PATH: process.env.PATH || '/usr/bin:/bin' },
    });
  } catch {
    return { available: false, reason: 'native_binary_unusable' };
  }
  const output = `${result?.stdout || ''}
${result?.stderr || ''}`;
  if (result?.error || result?.status !== 2 || !output.includes('usage: commanderd')) {
    return { available: false, reason: 'native_binary_unusable' };
  }
  return { available: true, reason: null };
}

function sum(ledgers, kind, state) {
  return ledgers.reduce((total, ledger) => total + (ledger.counts?.[kind]?.[state] || 0), 0);
}

export function runtimeHealthSnapshot({
  deviceId,
  persistDir = null,
  nativeCommanderdPath = null,
  startupError = false,
  nativeProbe = null,
} = {}) {
  const persistenceConfigured = Boolean(persistDir);
  const nativeConfigured = Boolean(nativeCommanderdPath);
  const probe = nativeConfigured ? (nativeProbe || probeNativeCommanderd(nativeCommanderdPath)) : null;
  const nativeAvailable = Boolean(probe?.available);
  const ledgers = persistenceConfigured
    ? [
        summarizeLedger(path.join(persistDir, 'runtime.json'), deviceId),
        summarizeLedger(path.join(persistDir, 'native-run-runtime.json'), deviceId),
        summarizeLedger(path.join(persistDir, 'native-tasks-runtime.json'), deviceId),
      ]
    : [];
  const ledgerErrors = ledgers.filter((ledger) => ['corrupt', 'wrong_device', 'invalid'].includes(ledger.status));
  const jobsLost = sum(ledgers, 'jobs', 'lost');
  const tasksLost = sum(ledgers, 'tasks', 'lost');
  const reasons = [];
  if (!nativeConfigured) reasons.push('native_execution_not_configured');
  if (nativeConfigured && !nativeAvailable) reasons.push(probe?.reason || 'native_binary_unavailable');
  if (!persistenceConfigured) reasons.push('runtime_persistence_disabled');
  if (ledgerErrors.length) reasons.push('runtime_ledger_invalid');
  if (startupError) reasons.push('runtime_initialization_failed');
  if (jobsLost + tasksLost > 0) reasons.push('lost_runtime_records');

  let status = 'healthy';
  if ((nativeConfigured && (!nativeAvailable || !persistenceConfigured)) || ledgerErrors.length || startupError) status = 'unhealthy';
  else if (reasons.length) status = 'degraded';

  return {
    status,
    ok: status !== 'unhealthy',
    execution_mode: nativeConfigured && nativeAvailable && persistenceConfigured && !startupError && !ledgerErrors.length
      ? 'native'
      : 'compatibility',
    native: { configured: nativeConfigured, available: nativeAvailable },
    persistence: {
      configured: persistenceConfigured,
      runtime_ledger: ledgers[0]?.status || 'disabled',
      native_run_ledger: ledgers[1]?.status || 'disabled',
      native_task_ledger: ledgers[2]?.status || 'disabled',
    },
    runtime: {
      jobs_running: sum(ledgers, 'jobs', 'running'),
      jobs_lost: jobsLost,
      tasks_running: sum(ledgers, 'tasks', 'running'),
      tasks_lost: tasksLost,
    },
    degraded_reasons: reasons,
  };
}
