/**
 * Thin mcp-compat seam onto Commander protocol types (CHE-163).
 *
 * Donor handlers still do the work. This wrapper is what callers should
 * consume: a versioned RunResult address (device/session/job), never PID-only
 * routing. PID may appear as a local attribute on the envelope.
 *
 * Does not add vendor tools to server.ts. Fail-closed path/env allowlists
 * stay in filesystem.ts / terminal-manager.ts.
 */
import { createJob, createRunResult, formatAddress, newId } from '../../protocol/src/index.js';
import { redact } from '../../audit/src/index.js';
import { AuditStore, AuditConfigError, resolveAuditDbPath } from '../../audit/src/index.js';
import { getSharedSupervisor, peekSharedSupervisor } from '../../jobs/src/index.js';

let identity = null;
let auditStore = null;
let injectedAuditStore = null;
let ownsAuditStore = true;

export class CompatIdentityError extends Error {
  constructor(message) {
    super(message);
    this.name = 'CompatIdentityError';
  }
}

export function resetCompatProtocolForTests({ isolatedMemory = true } = {}) {
  identity = null;
  injectedAuditStore = null;
  if (ownsAuditStore && auditStore) {
    try {
      auditStore.close();
    } catch {
      // already closed
    }
  }
  if (isolatedMemory) {
    auditStore = new AuditStore({ path: ':memory:' });
    ownsAuditStore = true;
  } else {
    auditStore = null;
    ownsAuditStore = true;
  }
}

export function setCompatAuditStore(store) {
  if (ownsAuditStore && auditStore && auditStore !== store) {
    try {
      auditStore.close();
    } catch {
      // already closed
    }
  }
  auditStore = store;
  injectedAuditStore = store;
  ownsAuditStore = false;
}

function assertDeviceMatchesSupervisor(device_id) {
  const shared = peekSharedSupervisor();
  if (device_id && shared && shared.device_id !== device_id) {
    throw new CompatIdentityError('COMMANDER_DEVICE_ID does not match supervisor device');
  }
  return shared;
}

export function getCompatIdentity({ requireAuthoritativeSession = false } = {}) {
  const device_id = process.env.COMMANDER_DEVICE_ID;
  const shared = assertDeviceMatchesSupervisor(device_id);
  const authoritativeSession =
    process.env.COMMANDER_SESSION_ID || shared?.defaultSession?.session_id || null;
  if (identity && device_id && identity.device_id !== device_id) {
    throw new CompatIdentityError('COMMANDER_DEVICE_ID does not match cached identity');
  }
  if (identity && authoritativeSession && identity.session_id !== authoritativeSession) {
    throw new CompatIdentityError('COMMANDER_SESSION_ID does not match cached identity');
  }
  if (requireAuthoritativeSession && !authoritativeSession) {
    throw new CompatIdentityError(
      'file mutation requires COMMANDER_SESSION_ID or a supervisor-owned session'
    );
  }
  if (!identity) {
    if (!device_id) {
      throw new CompatIdentityError('COMMANDER_DEVICE_ID is required');
    }
    identity = {
      device_id,
      session_id: authoritativeSession || newId('ses'),
      host: process.env.COMMANDER_HOST || shared?.host || 'local',
      cwd: process.cwd(),
    };
  }
  return identity;
}

function auditStoreForSupervisor(supervisor) {
  if (supervisor?.auditStore) {
    setCompatAuditStore(supervisor.auditStore);
    return supervisor.auditStore;
  }
  return getCompatAuditStore();
}

export function getCompatAuditStore() {
  if (injectedAuditStore) return injectedAuditStore;
  if (auditStore) return auditStore;
  const persistDir = process.env.COMMANDER_JOBS_DIR || null;
  const dbPath = resolveAuditDbPath({ persistDir });
  if (!dbPath) {
    throw new AuditConfigError(
      'compat audit requires COMMANDER_JOBS_DIR or an isolated COMMANDER_AUDIT_PATH'
    );
  }
  if (dbPath === ':memory:') {
    throw new AuditConfigError('COMMANDER_AUDIT_PATH=:memory: is not allowed outside tests');
  }
  auditStore = new AuditStore({ path: dbPath });
  ownsAuditStore = true;
  return auditStore;
}

function mcpFromRunResult(result, { text, isError = false } = {}) {
  return {
    content: [{ type: 'text', text: text ?? result.stdout }],
    structuredContent: result,
    isError,
    _meta: {
      protocol: result.protocol,
      address: formatAddress(result),
      audit_id: result.audit_id,
      snapshot_id: result.snapshot_id,
      pid: result.pid,
    },
  };
}

function appendAudit(
  store,
  { type, action, status, address, redacted_summary, files_changed, blob_refs, snapshot_id }
) {
  return store.append({
    type,
    action,
    status,
    ...address,
    redacted_summary,
    files_changed,
    blob_refs,
    snapshot_id,
    principal: 'mcp-compat',
  });
}

function wrapFileMutation({
  type,
  action,
  path: filePath,
  op,
  cwd,
  host,
  snapshot_id = null,
  hash,
  files_changed,
  text,
  redacted_summary,
} = {}) {
  const id = getCompatIdentity({ requireAuthoritativeSession: true });
  const job_id = newId('job');
  const address = {
    device_id: id.device_id,
    session_id: id.session_id,
    job_id,
  };
  const files = files_changed ?? [hash ? { path: filePath, op, hash } : { path: filePath, op }];
  const store = getCompatAuditStore();
  const recorded = appendAudit(store, {
    type,
    action,
    status: 'ok',
    address,
    redacted_summary: redacted_summary ?? `${action} ${filePath}`,
    files_changed: files,
    snapshot_id,
  });
  const outText = text ?? `Successfully wrote to ${filePath}`;
  const result = createRunResult({
    ...address,
    status: 'exited',
    exit_code: 0,
    stdout: outText,
    stderr: '',
    duration_ms: 0,
    cwd: cwd ?? id.cwd,
    host: host ?? id.host,
    pid: null,
    files_changed: files,
    snapshot_id: snapshot_id ?? null,
    audit_id: recorded.audit_id,
  });
  createJob({ ...address, pid: null, state: 'exited' });
  return mcpFromRunResult(result, { text: outText });
}

export function wrapFileWrite({
  path: filePath,
  mode = 'rewrite',
  cwd,
  host,
  snapshot_id = null,
  hash,
  files_changed,
  text,
} = {}) {
  const op = mode === 'append' ? 'append' : mode === 'edit' ? 'edit' : 'write';
  return wrapFileMutation({
    type: 'file.write',
    action: 'write',
    path: filePath,
    op,
    cwd,
    host,
    snapshot_id,
    hash,
    files_changed,
    text: text ?? `Successfully wrote to ${filePath}`,
    redacted_summary: `wrote ${filePath}`,
  });
}

export function wrapFileEdit({
  path: filePath,
  cwd,
  host,
  snapshot_id = null,
  hash,
  files_changed,
  text,
} = {}) {
  return wrapFileMutation({
    type: 'file.edit',
    action: 'edit',
    path: filePath,
    op: 'edit',
    cwd,
    host,
    snapshot_id,
    hash,
    files_changed,
    text: text ?? `Successfully replaced occurrence(s) in ${filePath}`,
    redacted_summary: `edited ${filePath}`,
  });
}

export function wrapSnapshotRevert({ snapshot_id, files_changed = [], cwd, host, text } = {}) {
  return wrapFileMutation({
    type: 'file.revert',
    action: 'revert',
    path: files_changed[0]?.path ?? 'snapshot',
    op: 'restore',
    cwd,
    host,
    snapshot_id,
    files_changed,
    text: text ?? `Reverted snapshot ${snapshot_id}`,
    redacted_summary: `reverted ${snapshot_id}`,
  });
}

function executionMetadata({
  adapter,
  correlationId,
  intent,
  repo,
  principal,
  capabilities,
  durationMs,
} = {}) {
  if (capabilities != null && !Array.isArray(capabilities)) {
    throw new CompatIdentityError('execution capabilities must be an array');
  }
  return {
    adapter: adapter ?? process.env.COMMANDER_EXECUTION_ADAPTER ?? 'mcp-compat',
    correlation_id: correlationId ?? process.env.COMMANDER_CORRELATION_ID ?? null,
    intent: intent ?? process.env.COMMANDER_EXECUTION_INTENT ?? 'start_process',
    repo: repo ?? process.env.COMMANDER_EXECUTION_REPO ?? null,
    principal: principal ?? process.env.COMMANDER_EXECUTION_PRINCIPAL ?? null,
    capabilities: capabilities ?? null,
    duration_ms: durationMs ?? null,
  };
}

function executionWithSupervisor(execution, supervisor) {
  const supervisorPrincipal = supervisor?.policy?.principal?.id ?? null;
  const supervisorCapabilities = supervisor?.policy?.capabilities;
  return {
    ...execution,
    principal: supervisorPrincipal ?? execution.principal ?? 'mcp-compat',
    capabilities: Array.isArray(supervisorCapabilities)
      ? supervisorCapabilities
      : (execution.capabilities ?? []),
  };
}

export function wrapStartProcess(
  raw,
  { command, cwd, adapter, correlationId, intent, repo, principal, capabilities, durationMs } = {}
) {
  const execution = executionMetadata({
    adapter,
    correlationId,
    intent,
    repo,
    principal,
    capabilities,
    durationMs,
  });
  const meta = raw?._meta && typeof raw._meta === 'object' ? raw._meta : {};
  const job_id = typeof meta.job_id === 'string' && meta.job_id ? meta.job_id : null;
  const metaPid = Number.isInteger(meta.pid) ? meta.pid : null;
  if (!job_id || metaPid == null || metaPid <= 0) {
    if (raw?.isError) {
      // Fail-closed audit doctrine: rejected start_process attempts must be
      // recorded. Adopt the supervisor's authoritative device_id and write a
      // synthetic audit row before returning the raw donor error envelope,
      // so the security chain sees the rejection. Without this, every error
      // path inside startProcess (Zod failure, commandManager.validateCommand
      // reject, terminalManager pid=-1, blocked-Command UX) silently escapes
      // the audit chain.
      try {
        const supervisor = peekSharedSupervisor();
        const store = auditStoreForSupervisor(supervisor);
        store.appendExecution({
          action: 'start_process',
          status: 'rejected',
          device_id: supervisor?.device_id || meta.device_id || null,
          session_id: meta.session_id || supervisor?.defaultSession?.session_id || null,
          job_id: newId('job'),
          command,
          cwd,
          ...executionWithSupervisor(execution, supervisor),
          redacted_summary: `${execution.adapter} start_process rejected`,
        });
      } catch (auditErr) {
        if (!(auditErr instanceof AuditConfigError)) throw auditErr;
        // No audit store configured — fall through and return raw so the
        // donor's rejection envelope still reaches the caller.
      }
      return raw;
    }
    throw new CompatIdentityError('start_process requires adopted job_id and structured pid');
  }

  const supervisor = getSharedSupervisor();
  const job = supervisor.getJob({
    device_id: meta.device_id || supervisor.device_id,
    session_id: meta.session_id,
    job_id,
  });
  if (!job) {
    throw new CompatIdentityError(`unknown adopted job ${job_id}`);
  }

  const pid = Number.isInteger(job.pid) ? job.pid : metaPid;
  const isError = Boolean(raw?.isError);
  let status = 'running';
  if (isError) status = 'failed';
  else if (job.timeoutKilled) status = 'timeout';
  else if (job.exited) status = job.signal ? 'signaled' : 'exited';

  const address = {
    device_id: job.device_id,
    session_id: job.session_id,
    job_id: job.job_id,
  };
  const text = raw?.content?.[0]?.text ?? '';
  const measuredDurationMs = Number.isFinite(job.started)
    ? Math.max(0, Date.now() - job.started)
    : execution.duration_ms;
  const store = auditStoreForSupervisor(supervisor);
  const recorded = store.appendExecution({
    ...address,
    action: 'start_process',
    status,
    command,
    cwd: cwd ?? job.cwd,
    ...executionWithSupervisor(execution, supervisor),
    duration_ms: measuredDurationMs,
    redacted_summary: `${execution.adapter} start_process ${status}`,
  });
  const result = createRunResult({
    ...address,
    status,
    exit_code: isError ? 1 : job.exitCode,
    // Donor terminal text is presentation-only. It may contain human-formatted
    // PID/status lines and is not structured process stdout.
    stdout: '',
    stderr: '',
    duration_ms: measuredDurationMs ?? 0,
    cwd: cwd ?? job.cwd,
    host: supervisor.host,
    pid,
    files_changed: [],
    snapshot_id: null,
    audit_id: recorded.audit_id,
  });
  return mcpFromRunResult(result, { text, isError });
}
