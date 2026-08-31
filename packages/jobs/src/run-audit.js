import { AuditWriteError, redact } from '../../audit/src/index.js';

export const TERMINAL_RUN_STATUSES = new Set(['exited', 'signaled', 'timeout', 'failed']);

export function shouldAppendRunAudit(status, waitReason) {
  if (waitReason === 'snapshot' || waitReason === 'idle' || waitReason === 'regex') return false;
  return TERMINAL_RUN_STATUSES.has(status);
}

/**
 * Purpose-built chain event for a terminal run. Does not spread stdout, stderr,
 * env, or secrets onto the audit row.
 */
export function appendRunAudit(
  store,
  {
    device_id,
    session_id,
    job_id,
    status,
    command,
    exitCode,
    principal,
    waitReason,
  } = {},
) {
  if (!store) return null;
  if (!shouldAppendRunAudit(status, waitReason)) return null;
  try {
    return store.append({
      type: 'job.result',
      action: 'run',
      status,
      device_id,
      session_id,
      job_id,
      principal: principal ?? 'jobs',
      redacted_summary: redact(
        `run ${status} exit=${exitCode ?? 'null'} ${String(command ?? '').slice(0, 120)}`,
      ),
      files_changed: [],
    });
  } catch (err) {
    if (err instanceof AuditWriteError) throw err;
    throw new AuditWriteError(err instanceof Error ? err.message : String(err), { cause: err });
  }
}
