import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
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


export function runResultFromNative(snapshot, {
  waitReason = 'snapshot',
  durationMs = 0,
  cwd = '',
  host = '',
  auditStore = null,
  principal = 'jobs',
} = {}) {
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

const KILL_GRACE_MS = 250;

function signalNativeTargetFromLedger(statePath, jobId, signal) {
  if (process.platform === 'win32' || !statePath || !jobId) return;
  try {
    const runtime = JSON.parse(readFileSync(statePath, 'utf8'));
    const job = runtime.jobs?.find((item) => item.job_id === jobId && item.runtime_owner === 'commanderd');
    const pgid = Number(job?.pgid);
    if (!Number.isInteger(pgid) || pgid <= 0) return;
    try { process.kill(-pgid, signal); } catch {}
  } catch {
    // Ledger may not exist yet or may be between atomic replacements.
  }
}

function signalCommanderd(child, signal) {
  try {
    child.kill(signal);
  } catch {
    // Child may already be gone.
  }
  // Safe even without detached:true: kill(-child.pid) targets PGID==child.pid,
  // which only exists if commanderd is its own group leader. A non-leader
  // child shares Node's PGID, so this call is ESRCH rather than a self-kill.
  if (process.platform === 'win32' || !child.pid) return;
  try {
    process.kill(-child.pid, signal);
  } catch {
    // No distinct process group, or already reaped.
  }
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
  if (!prepared?.command && !prepared?.executable) throw new Error('prepared command or executable is required');
  const startedAt = Date.now();
  await client.spawn(prepared);
  if (prepared.stdin != null) await client.writeStdin(prepared.job_id, prepared.stdin);
  await client.closeStdin(prepared.job_id);
  for (;;) {
    const snapshot = await client.snapshot(prepared.job_id);
    const durationMs = Date.now() - startedAt;
    if (snapshot.state !== 'running') {
      return runResultFromNative(snapshot, {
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
      return runResultFromNative(cancelled, {
        waitReason: 'timeout',
        durationMs: Date.now() - startedAt,
        cwd: prepared.cwd,
        host,
        auditStore,
        principal,
      });
    }
    await new Promise((resolve) => setTimeout(resolve, Math.max(1, pollMs)));
  }
}

export function runWithCommanderd({
  commanderdPath,
  statePath,
  prepared,
  timeoutMs = 10_000,
  host = 'local',
  auditStore = null,
  principal = 'jobs',
} = {}) {
  if (!commanderdPath) throw new Error('commanderdPath is required');
  if (!statePath) throw new Error('native commanderd run requires persistent runtime state');
  if (!prepared?.command && !prepared?.executable) throw new Error('prepared command or executable is required');

  return new Promise((resolve, reject) => {
    const child = spawn(commanderdPath, ['run-json'], {
      env: buildChildEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    let killGraceTimer = null;
    const clearKillTimers = () => {
      clearTimeout(killTimer);
      clearTimeout(killGraceTimer);
    };
    const killTimer = setTimeout(() => {
      if (settled) return;
      signalCommanderd(child, 'SIGTERM');
      killGraceTimer = setTimeout(() => {
        if (settled) return;
        // SIGKILL bypasses commanderd Drop cleanup. Kill the target PGID from
        // the persisted native ledger first, then hard-kill commanderd.
        signalNativeTargetFromLedger(statePath, prepared.job_id, 'SIGKILL');
        signalCommanderd(child, 'SIGKILL');
      }, KILL_GRACE_MS);
    }, Math.max(1, Number(timeoutMs) + 2_000));
    child.stdout.on('data', (buf) => { stdout += buf.toString(); });
    child.stderr.on('data', (buf) => { stderr += buf.toString(); });
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      clearKillTimers();
      reject(error);
    });
    child.on('close', (code, signal) => {
      if (settled) return;
      settled = true;
      clearKillTimers();
      if (code !== 0) {
        reject(new Error(`commanderd run-json failed (${code ?? signal ?? 'unknown'}): ${stderr.trim()}`));
        return;
      }
      try {
        const native = JSON.parse(stdout);
        const snapshot = native.snapshot;
        resolve(runResultFromNative(snapshot, {
          waitReason: native.wait_reason,
          durationMs: native.duration_ms,
          cwd: prepared.cwd,
          host,
          auditStore,
          principal,
        }));
      } catch (error) {
        reject(error);
      }
    });
    child.stdin.end(JSON.stringify({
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
    }));
  });
}
