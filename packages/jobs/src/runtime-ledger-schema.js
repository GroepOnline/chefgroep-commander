export const LEDGER_STATES = [
  'open',
  'running',
  'exited',
  'signaled',
  'failed',
  'timeout',
  'cancelled',
  'lost',
];

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isU64(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function isI32OrNull(value) {
  return (
    value === undefined ||
    value === null ||
    (Number.isInteger(value) && value >= -2147483648 && value <= 2147483647)
  );
}

function isStringOrNull(value) {
  return value === undefined || value === null || typeof value === 'string';
}

function validSession(item) {
  return (
    isRecord(item) &&
    typeof item.session_id === 'string' &&
    typeof item.cwd === 'string' &&
    LEDGER_STATES.includes(item.state) &&
    isU64(item.updated_at_ms)
  );
}

function validJob(item) {
  return (
    isRecord(item) &&
    typeof item.job_id === 'string' &&
    typeof item.session_id === 'string' &&
    isI32OrNull(item.pid) &&
    isI32OrNull(item.pgid) &&
    LEDGER_STATES.includes(item.state) &&
    isI32OrNull(item.exit_code) &&
    isStringOrNull(item.signal) &&
    (item.cleanup_pending === undefined || typeof item.cleanup_pending === 'boolean') &&
    isStringOrNull(item.runtime_owner) &&
    isStringOrNull(item.reason) &&
    isU64(item.updated_at_ms)
  );
}

function validTask(item) {
  return (
    isRecord(item) &&
    typeof item.task_id === 'string' &&
    typeof item.session_id === 'string' &&
    isStringOrNull(item.job_id) &&
    isStringOrNull(item.agent_type) &&
    isStringOrNull(item.cwd) &&
    LEDGER_STATES.includes(item.state) &&
    isStringOrNull(item.reason) &&
    isU64(item.updated_at_ms)
  );
}

export function ledgerStructureError(value, deviceId) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return 'invalid';
  if (
    value.schema_version !== 1 ||
    typeof value.device_id !== 'string' ||
    value.device_id.length === 0 ||
    !Array.isArray(value.sessions) ||
    !Array.isArray(value.jobs) ||
    !Array.isArray(value.tasks)
  ) {
    return 'invalid';
  }
  if (value.device_id !== deviceId) return 'wrong_device';
  if (
    !value.sessions.every(validSession) ||
    !value.jobs.every(validJob) ||
    !value.tasks.every(validTask)
  ) {
    return 'invalid';
  }
  return null;
}

/**
 * Parse and validate a runtime ledger document. Throws on corrupt JSON,
 * wrong-device affinity, or structurally invalid records.
 */
export function parseRuntimeLedger(raw, deviceId) {
  let value;
  try {
    value = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    throw new Error('runtime ledger is corrupt');
  }
  const structure = ledgerStructureError(value, deviceId);
  if (structure === 'wrong_device') {
    throw new Error(`runtime state belongs to ${value.device_id}, not ${deviceId}`);
  }
  if (structure === 'invalid') {
    throw new Error('runtime ledger is structurally invalid');
  }
  return {
    schema_version: 1,
    device_id: deviceId,
    sessions: [...value.sessions],
    jobs: [...value.jobs],
    tasks: [...value.tasks],
  };
}
