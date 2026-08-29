import fs from 'node:fs';
import path from 'node:path';

const STATES = ['open', 'running', 'exited', 'signaled', 'failed', 'timeout', 'cancelled', 'lost'];

function emptyCounts() {
  return Object.fromEntries(STATES.map((state) => [state, 0]));
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isU64(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function isI32OrNull(value) {
  return value === undefined || value === null ||
    (Number.isInteger(value) && value >= -2147483648 && value <= 2147483647);
}

function isStringOrNull(value) {
  return value === undefined || value === null || typeof value === 'string';
}

function validSession(item) {
  return isRecord(item) && typeof item.session_id === 'string' && typeof item.cwd === 'string' &&
    STATES.includes(item.state) && isU64(item.updated_at_ms);
}

function validJob(item) {
  return isRecord(item) && typeof item.job_id === 'string' && typeof item.session_id === 'string' &&
    isI32OrNull(item.pid) && isI32OrNull(item.pgid) && STATES.includes(item.state) &&
    isI32OrNull(item.exit_code) && isStringOrNull(item.signal) &&
    isStringOrNull(item.runtime_owner) && isStringOrNull(item.reason) && isU64(item.updated_at_ms);
}

function validTask(item) {
  return isRecord(item) && typeof item.task_id === 'string' && typeof item.session_id === 'string' &&
    isStringOrNull(item.job_id) && isStringOrNull(item.agent_type) && isStringOrNull(item.cwd) &&
    STATES.includes(item.state) && isStringOrNull(item.reason) && isU64(item.updated_at_ms);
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
  if (!value.sessions.every(validSession) || !value.jobs.every(validJob) || !value.tasks.every(validTask)) {
    return { status: 'invalid', present: true, counts };
  }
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
