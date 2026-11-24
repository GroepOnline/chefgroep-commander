import fs from 'node:fs';
import path from 'node:path';
import { ensureStateDir } from './paths.js';
import { parseRuntimeLedger } from './runtime-ledger-schema.js';
import { emitNotionBridgeReceipt } from './notion-bridge-receipt.js';

const STATE_FILE = 'runtime.json';
const TASK_STATE = Object.freeze({
  running: 'running',
  done: 'exited',
  failed: 'failed',
  rejected: 'cancelled',
});

function nowMs() {
  return Date.now();
}

function cleanState(value, fallback = 'failed') {
  const allowed = new Set([
    'open',
    'running',
    'exited',
    'signaled',
    'failed',
    'timeout',
    'cancelled',
    'lost',
  ]);
  return allowed.has(value) ? value : fallback;
}

export class RuntimeLedgerAdapter {
  constructor({ device_id, persistDir = null, receiptEmitter = emitNotionBridgeReceipt } = {}) {
    this.device_id = device_id;
    this.persistDir = persistDir ? ensureStateDir(persistDir) : null;
    this.file = this.persistDir ? path.join(this.persistDir, STATE_FILE) : null;
    this.receiptEmitter = typeof receiptEmitter === 'function' ? receiptEmitter : null;
    this.state = this._load();
  }

  _empty() {
    return {
      schema_version: 1,
      device_id: this.device_id,
      sessions: [],
      jobs: [],
      tasks: [],
    };
  }

  _load() {
    if (!this.file || !fs.existsSync(this.file)) return this._empty();
    return parseRuntimeLedger(fs.readFileSync(this.file, 'utf8'), this.device_id);
  }

  reload() {
    this.state = this._load();
    return this.state;
  }

  _upsert(collection, key, value) {
    const index = collection.findIndex((entry) => entry[key] === value[key]);
    if (index === -1) collection.push(value);
    else collection[index] = value;
  }

  recordSession(session) {
    if (!this.file || !session) return;
    // Another runtime may have persisted quarantine since this adapter loaded.
    // Ordinary metadata updates must start from the latest validated snapshot.
    this.reload();
    this._upsert(this.state.sessions, 'session_id', {
      session_id: session.session_id,
      cwd: session.cwd,
      state: cleanState(session.status || 'open', 'open'),
      updated_at_ms: nowMs(),
    });
    this._save();
  }

  recordJob(job, reason = null) {
    if (!this.file || !job) return;
    this.reload();
    const previous = this.state.jobs.find((entry) => entry.job_id === job.job_id);
    const cleanupPending = previous?.cleanup_pending === true || job.cleanup_pending === true;
    const state = cleanState(job.state || 'running');
    const resolvedReason = reason ?? (cleanupPending ? (previous?.reason ?? null) : null);
    this._upsert(this.state.jobs, 'job_id', {
      job_id: job.job_id,
      session_id: job.session_id,
      pid: Number.isInteger(job.pid) ? job.pid : null,
      pgid: Number.isInteger(job.pgid) ? job.pgid : null,
      state,
      exit_code: Number.isInteger(job.exitCode) ? job.exitCode : null,
      signal: job.signal || null,
      runtime_owner: job.runtime_owner || 'node',
      ...(cleanupPending ? { cleanup_pending: true } : {}),
      reason: resolvedReason,
      updated_at_ms: nowMs(),
    });
    this._save();
    this.receiptEmitter?.({ kind: 'job', id: job.job_id, state, reason: resolvedReason });
  }

  recordTask(task) {
    if (!this.file || !task?.task_id) return;
    const sessionId = task.evidence?.session_id || task.session_id;
    if (typeof sessionId !== 'string' || !sessionId) {
      throw new Error('runtime ledger task requires a non-empty string session_id');
    }
    this.reload();
    const status = TASK_STATE[task.status] || cleanState(task.status);
    this._upsert(this.state.tasks, 'task_id', {
      task_id: task.task_id,
      session_id: sessionId,
      job_id: task.evidence?.job_id || task.job_id || null,
      agent_type: task.agent_type || null,
      cwd: task.cwd || null,
      state: status,
      reason: task.error || null,
      updated_at_ms: nowMs(),
    });
    this._save();
    this.receiptEmitter?.({
      kind: 'task',
      id: task.task_id,
      state: status,
      reason: task.error || null,
    });
  }

  _save() {
    if (!this.file) return;
    const tmp = `${this.file}.tmp-${process.pid}`;
    const payload = `${JSON.stringify(this.state, null, 2)}\n`;
    fs.writeFileSync(tmp, payload, { mode: 0o600 });
    fs.renameSync(tmp, this.file);
    try {
      const dir = fs.openSync(this.persistDir, 'r');
      try {
        fs.fsyncSync(dir);
      } finally {
        fs.closeSync(dir);
      }
    } catch {
      // Best effort on filesystems that cannot fsync directories.
    }
  }
}
