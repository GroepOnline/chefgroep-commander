import fs from 'node:fs';
import path from 'node:path';

const STATES = ['open', 'running', 'exited', 'signaled', 'failed', 'timeout', 'cancelled', 'lost'];

function emptyCounts() {
  return Object.fromEntries(STATES.map((state) => [state, 0]));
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
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return { status: 'invalid', present: true, counts };
  }
  if (value.schema_version !== 1 ||
      typeof value.device_id !== 'string' || value.device_id.length === 0 ||
      !Array.isArray(value.sessions) || !Array.isArray(value.jobs) || !Array.isArray(value.tasks)) {
    return { status: 'invalid', present: true, counts };
  }
  if (value.device_id !== deviceId) {
    return { status: 'wrong_device', present: true, counts };
  }
  for (const [key, source] of [['jobs', value.jobs], ['tasks', value.tasks]]) {
    for (const item of source) {
      if (!item || typeof item !== 'object' || !STATES.includes(item.state)) {
        return { status: 'invalid', present: true, counts };
      }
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

function sum(ledgers, kind, state) {
  return ledgers.reduce((total, ledger) => total + (ledger.counts?.[kind]?.[state] || 0), 0);
}

export function runtimeHealthSnapshot({
  deviceId,
  persistDir = null,
  nativeCommanderdPath = null,
  startupError = false,
} = {}) {
  const persistenceConfigured = Boolean(persistDir);
  const nativeConfigured = Boolean(nativeCommanderdPath);
  const nativeAvailable = executable(nativeCommanderdPath);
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
  if (nativeConfigured && !nativeAvailable) reasons.push('native_binary_unavailable');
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
    execution_mode: nativeConfigured && nativeAvailable && persistenceConfigured && !startupError ? 'native' : 'compatibility',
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
