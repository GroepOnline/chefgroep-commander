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
import {
  boundWindow,
  createJob,
  createRunResult,
  formatAddress,
  newId,
} from '../../protocol/src/index.js';
import { AuditStore } from '../../audit/src/index.js';

let identity = null;
let auditStore = null;

export function resetCompatProtocolForTests() {
  identity = null;
  if (auditStore) {
    try {
      auditStore.close();
    } catch {
      // already closed
    }
  }
  auditStore = null;
}

export function getCompatIdentity() {
  if (!identity) {
    identity = {
      device_id: process.env.COMMANDER_DEVICE_ID || newId('dev'),
      session_id: process.env.COMMANDER_SESSION_ID || newId('ses'),
      host: process.env.COMMANDER_HOST || 'local',
      cwd: process.cwd(),
    };
  }
  return identity;
}

export function getCompatAuditStore() {
  if (auditStore) return auditStore;
  const filePath = process.env.COMMANDER_AUDIT_PATH;
  auditStore = filePath ? new AuditStore({ path: filePath }) : new AuditStore({ path: ':memory:' });
  return auditStore;
}

function pidFromMcpResult(raw) {
  if (Number.isInteger(raw?._meta?.pid)) return raw._meta.pid;
  const text = raw?.content?.[0]?.text ?? '';
  const match = text.match(/PID (-?\d+)/i);
  return match ? Number(match[1]) : null;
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

function appendAudit(store, { type, action, status, address, redacted_summary, files_changed, blob_refs, snapshot_id }) {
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
  const id = getCompatIdentity();
  const job_id = newId('job');
  const address = {
    device_id: id.device_id,
    session_id: id.session_id,
    job_id,
  };
  const files = files_changed ?? [
    hash ? { path: filePath, op, hash } : { path: filePath, op },
  ];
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

export function wrapSnapshotRevert({
  snapshot_id,
  files_changed = [],
  cwd,
  host,
  text,
} = {}) {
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

export function wrapStartProcess(raw, { command, cwd } = {}) {
  const id = getCompatIdentity();
  const job_id = newId('job');
  const address = {
    device_id: id.device_id,
    session_id: id.session_id,
    job_id,
  };
  const text = raw?.content?.[0]?.text ?? '';
  const pid = pidFromMcpResult(raw);
  const isError = Boolean(raw?.isError);
  let status = 'running';
  if (isError) status = 'failed';
  else if (/Process (exited|finished)|✅/i.test(text)) status = 'exited';
  const store = getCompatAuditStore();
  const bounded = boundWindow(text);
  const blob_refs = [];
  if (bounded.truncated) {
    blob_refs.push(store.putBlob(text));
  }
  const recorded = appendAudit(store, {
    type: isError ? 'job.fail' : 'job.start',
    action: 'start_process',
    status,
    address,
    redacted_summary: `start_process ${String(command ?? '').slice(0, 80)}`,
    blob_refs,
  });
  const result = createRunResult({
    ...address,
    status,
    exit_code: isError ? 1 : null,
    stdout: text,
    stderr: '',
    duration_ms: 0,
    cwd: cwd ?? id.cwd,
    host: id.host,
    pid,
    files_changed: [],
    snapshot_id: null,
    audit_id: recorded.audit_id,
  });
  createJob({ ...address, pid, state: status });
  return mcpFromRunResult(result, { text, isError });
}
