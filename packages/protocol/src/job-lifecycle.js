export const JOB_LIFECYCLE_STATES = Object.freeze([
  'queued',
  'spawning',
  'running',
  'waiting_input',
  'idle',
  'detached',
  'exited',
  'failed',
  'cancelled',
  'timed_out',
  'lost',
  'policy_denied',
]);

const STATE_MAP = Object.freeze({
  created: 'queued',
  open: 'queued',
  queued: 'queued',
  spawning: 'spawning',
  running: 'running',
  waiting_input: 'waiting_input',
  idle: 'idle',
  detached: 'detached',
  exited: 'exited',
  signaled: 'failed',
  failed: 'failed',
  cancelled: 'cancelled',
  timeout: 'timed_out',
  timed_out: 'timed_out',
  lost: 'lost',
  policy_denied: 'policy_denied',
});

export function normalizeJobState(state) {
  const normalized = STATE_MAP[String(state || '').toLowerCase()];
  if (!normalized) throw new Error(`unknown job lifecycle state: ${state}`);
  return normalized;
}

export function createJobLifecycle(input = {}) {
  if (!input.device_id || !input.session_id || !input.job_id) {
    throw new Error('job lifecycle requires device_id, session_id and job_id');
  }
  return {
    device_id: input.device_id,
    session_id: input.session_id,
    job_id: input.job_id,
    state: normalizeJobState(input.state),
    pid: Number.isInteger(input.pid) ? input.pid : null,
    exit_code: Number.isInteger(input.exit_code) ? input.exit_code : null,
    signal: typeof input.signal === 'string' ? input.signal : null,
    stdout_cursor: Number.isInteger(input.stdout_cursor) ? input.stdout_cursor : 0,
    stderr_cursor: Number.isInteger(input.stderr_cursor) ? input.stderr_cursor : 0,
    created_at: typeof input.created_at === 'string' ? input.created_at : null,
    updated_at: typeof input.updated_at === 'string' ? input.updated_at : null,
    owner: typeof input.owner === 'string' ? input.owner : null,
    parent_task_id: typeof input.parent_task_id === 'string' ? input.parent_task_id : null,
  };
}
