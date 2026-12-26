import { spawn } from 'node:child_process';
import { createRunResult } from '../../protocol/src/index.js';
import { buildChildEnv } from './env.js';
import { appendRunAudit } from './run-audit.js';

export function nativeStatus(snapshot, waitReason) {
  if (waitReason === 'timeout' || snapshot.state === 'timeout') return 'timeout';
  if (snapshot.state === 'cancelled') return 'signaled';
  // A nonzero exit is a normal terminal outcome: match the Node path, which
  // reports 'exited' and carries the failure in exit_code rather than emitting
  // the 'failed' status. Turning on native execution must not change the shape.
  if (snapshot.state === 'exited' || snapshot.state === 'failed') return 'exited';
  if (snapshot.state === 'signaled') return 'signaled';
  if (snapshot.state === 'running') return 'running';
  return 'failed';
}

export function runResultFromNative(
  snapshot,
  {
    waitReason = 'snapshot',
    durationMs = 0,
    cwd = '',
    host = '',
    auditStore = null,
    principal = 'jobs',
  } = {}
) {
  const status = nativeStatus(snapshot, waitReason);
  const recorded = appendRunAudit(auditStore, {
    device_id: snapshot.device_id,
    session_id: snapshot.session_id,
    job_id: snapshot.job_id,
    status,
    command: snapshot.command,
    exitCode: snapshot.exit_code,
    principal,
    waitReason,
  });
  const result = createRunResult({
    status,
    exit_code: snapshot.exit_code,
    signal: snapshot.signal,
    stdout: snapshot.stdout,
    stderr: snapshot.stderr,
    duration_ms: durationMs,
    cwd,
    host,
    device_id: snapshot.device_id,
    session_id: snapshot.session_id,
    job_id: snapshot.job_id,
    pid: snapshot.pid,
    files_changed: [],
    snapshot_id: null,
    audit_id: recorded?.audit_id ?? null,
  });
  if (Number.isInteger(snapshot?.stdout_cursor)) result.stdout_cursor = snapshot.stdout_cursor;
  if (Number.isInteger(snapshot?.stderr_cursor)) result.stderr_cursor = snapshot.stderr_cursor;
  return result;
}

// The controller gets the same bounded grace as the screen watchdog before
// SIGKILL. A shorter window loses the graceful path as soon as the runner is
// busy enough that the controller's signal handler is not scheduled promptly.
const KILL_GRACE_MS = 1_000;

function signalCommanderd(child, signal) {
  // Only this still-active Child handle is ours. A ledger PGID or a reaped
  // controller PID cannot authorize a process-group signal after ID reuse.
  if (!child.pid || child.exitCode != null || child.signalCode != null) return false;
  try {
    return child.kill(signal);
  } catch {
    return false;
  }
}

function cleanupPendingError() {
  const error = new Error(
    'native_cleanup_pending: commanderd run-json exceeded its watchdog; target cleanup is unverified and requires operator reconciliation'
  );
  error.code = 'NATIVE_CLEANUP_PENDING';
  error.cleanup_pending = true;
  return error;
}

export async function runWithCommanderdClient({
  client,
  prepared,
  timeoutMs = 10_000,
  host = 'local',
  pollMs = 20,
  auditStore = null,
  principal = 'jobs',
} = {}) {
  if (!client) throw new Error('native commanderd client is required');
  if (!prepared?.command && !prepared?.executable)
    throw new Error('prepared command or executable is required');
  const startedAt = Date.now();
  const spawned = await client.spawn(prepared);
  const toResult = (snapshot, waitReason) =>
    runResultFromNative(snapshot, {
      waitReason,
      durationMs: Date.now() - startedAt,
      cwd: prepared.cwd,
      host,
      auditStore,
      principal,
    });
  try {
    if (prepared.stdin != null) await client.writeStdin(prepared.job_id, prepared.stdin);
    const afterClose = await client.closeStdin(prepared.job_id);
    const initialSnapshot = afterClose || spawned;
    if (initialSnapshot && initialSnapshot.state !== 'running') {
      client.clearTerminalEvent?.(prepared.job_id);
      return toResult(initialSnapshot, 'exit');
    }
    const useEvents =
      typeof client.waitForExit === 'function' &&
      (typeof client.supportsExitEvents !== 'function' || client.supportsExitEvents());
    if (useEvents) {
      const remainingMs = timeoutMs - (Date.now() - startedAt);
      if (remainingMs <= 0) {
        const cancelled = await client.cancel(prepared.job_id);
        client.clearTerminalEvent?.(prepared.job_id);
        return toResult(cancelled, 'timeout');
      }
      try {
        const snapshot = await client.waitForExit(prepared.job_id, { timeoutMs: remainingMs });
        return toResult(snapshot, 'exit');
      } catch (waitError) {
        if (waitError?.code === 'JOB_WAIT_TIMEOUT') {
          const cancelled = await client.cancel(prepared.job_id);
          client.clearTerminalEvent?.(prepared.job_id);
          return toResult(cancelled, 'timeout');
        }
        throw waitError;
      }
    }
    for (;;) {
      const snapshot = await client.snapshot(prepared.job_id, { includeOutput: false });
      const durationMs = Date.now() - startedAt;
      if (snapshot.state !== 'running') {
        const fullSnapshot = await client.snapshot(prepared.job_id);
        return runResultFromNative(fullSnapshot, {
          waitReason: 'exit',
          durationMs,
          cwd: prepared.cwd,
          host,
          auditStore,
          principal,
        });
      }
      if (durationMs >= timeoutMs) {
        const cancelled = await client.cancel(prepared.job_id);
        return toResult(cancelled, 'timeout');
      }
      await new Promise((resolve) => setTimeout(resolve, Math.max(1, pollMs)));
    }
  } catch (error) {
    client.clearTerminalEvent?.(prepared.job_id);
    // spawn succeeded, so a stalled wait/snapshot (or stdin) must not leave the
    // native job running after the caller sees a rejection.
    try {
      await client.cancel(prepared.job_id, {
        timeoutMs: Math.min(Number(client.requestTimeoutMs) || 2_000, 2_000),
      });
    } catch {
      // The supervisor may already be gone; preserve the original error.
    }
    throw error;
  }
}

export function runWithCommanderd({
  commanderdPath,
  statePath,
  prepared,
  timeoutMs = 10_000,
  killGraceMs = KILL_GRACE_MS,
  host = 'local',
  auditStore = null,
  principal = 'jobs',
} = {}) {
  if (!commanderdPath) throw new Error('commanderdPath is required');
  if (!statePath) throw new Error('native commanderd run requires persistent runtime state');
  if (!prepared?.command && !prepared?.executable)
    throw new Error('prepared command or executable is required');
  const graceMs = Number(killGraceMs);
  if (!Number.isInteger(graceMs) || graceMs < 0 || graceMs > 60_000)
    throw new Error('killGraceMs must be an integer between 0 and 60000');

  return new Promise((resolve, reject) => {
    const child = spawn(commanderdPath, ['run-json'], {
      env: buildChildEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    let cleanupPending = null;
    let stdinError = null;
    let killGraceTimer = null;
    const clearKillTimers = () => {
      clearTimeout(killTimer);
      clearTimeout(killGraceTimer);
    };
    const closePipes = () => {
      child.stdin.destroy();
      child.stdout.destroy();
      child.stderr.destroy();
    };
    const rejectPendingCleanup = () => {
      if (settled) return;
      settled = true;
      clearKillTimers();
      // Descendants may still hold these pipes after the controller exits.
      // Do not wait for EOF or claim those unowned processes were cleaned up.
      closePipes();
      reject(cleanupPending);
    };
    const killTimer = setTimeout(
      () => {
        if (settled) return;
        cleanupPending = cleanupPendingError();
        if (!signalCommanderd(child, 'SIGTERM')) {
          rejectPendingCleanup();
          return;
        }
        killGraceTimer = setTimeout(() => {
          if (settled) return;
          // Native target cleanup needs the Rust supervisor's live ownership
          // proof. The JS watchdog may only terminate its own controller.
          signalCommanderd(child, 'SIGKILL');
          rejectPendingCleanup();
        }, graceMs);
      },
      Math.max(1, Number(timeoutMs) + 2_000)
    );
    child.stdout.on('data', (buf) => {
      stdout += buf.toString();
    });
    child.stderr.on('data', (buf) => {
      stderr += buf.toString();
    });
    child.stdin.on('error', (error) => {
      // An early exit or a closed input pipe can race the payload write. Keep
      // the watchdog active until this owned controller closes or is stopped.
      stdinError ||= error;
    });
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearKillTimers();
      reject(cleanupPending || error);
    });
    child.on('close', (code, signal) => {
      if (settled) return;
      settled = true;
      clearKillTimers();
      if (cleanupPending) {
        reject(cleanupPending);
        return;
      }
      if (code !== 0) {
        reject(
          new Error(`commanderd run-json failed (${code ?? signal ?? 'unknown'}): ${stderr.trim()}`)
        );
        return;
      }
      // Only a controller that exited 0 leaves the payload unproven. When it
      // failed, the exit status and stderr are the diagnosis, so a racing
      // EPIPE from the payload write must not replace them.
      if (stdinError) {
        reject(stdinError);
        return;
      }
      try {
        const native = JSON.parse(stdout);
        const snapshot = native.snapshot;
        resolve(
          runResultFromNative(snapshot, {
            waitReason: native.wait_reason,
            durationMs: native.duration_ms,
            cwd: prepared.cwd,
            host,
            auditStore,
            principal,
          })
        );
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end(
      JSON.stringify({
        state_path: statePath,
        device_id: prepared.device_id,
        session_id: prepared.session_id,
        job_id: prepared.job_id,
        command: prepared.command,
        executable: prepared.executable,
        args: prepared.args || [],
        stdin: prepared.stdin ?? null,
        cwd: prepared.cwd,
        env: prepared.env,
        timeout_ms: timeoutMs,
        wait: 'exit',
      })
    );
  });
}
