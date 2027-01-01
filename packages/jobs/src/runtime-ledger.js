import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { ensureStateDir } from './paths.js';
import { parseRuntimeLedger } from './runtime-ledger-schema.js';
import { emitNotionBridgeReceipt } from './notion-bridge-receipt.js';

const STATE_FILE = 'runtime.json';
const DEFAULT_MAX_TERMINAL_PER_COLLECTION = 500;
const DEFAULT_RETRY_BASE_DELAY_MS = 50;
const DEFAULT_RETRY_MAX_DELAY_MS = 5000;
const DEFAULT_MAX_RETRY_ATTEMPTS = 5;
const FILE_WRITE_LOCKS = new Map();
const FILE_COORDINATION = new Map();
let mutationSeq = 0;
const ALLOWED_STATES = new Set([
  'open',
  'running',
  'exited',
  'signaled',
  'failed',
  'timeout',
  'cancelled',
  'lost',
]);
const TERMINAL_STATES = new Set([
  'exited',
  'signaled',
  'failed',
  'timeout',
  'cancelled',
  'lost',
]);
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
  return ALLOWED_STATES.has(value) ? value : fallback;
}

function normalizeRetentionCap(value) {
  if (value === null || value === Infinity) return null;
  if (Number.isInteger(value) && value >= 0) return value;
  return DEFAULT_MAX_TERMINAL_PER_COLLECTION;
}

function normalizePositiveInt(value, fallback) {
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

function normalizeNonNegativeInt(value, fallback) {
  return Number.isInteger(value) && value >= 0 ? value : fallback;
}

function nextMutationSeq() {
  mutationSeq += 1;
  return mutationSeq;
}

function getFileCoordination(filePath) {
  const key = path.resolve(filePath);
  let entry = FILE_COORDINATION.get(key);
  if (!entry) {
    entry = { generation: 0, lastWrittenSeq: new Map() };
    FILE_COORDINATION.set(key, entry);
  }
  return entry;
}

function getFileGeneration(filePath) {
  return FILE_COORDINATION.get(path.resolve(filePath))?.generation ?? 0;
}

function bumpFileGeneration(filePath) {
  const entry = getFileCoordination(filePath);
  entry.generation += 1;
  return entry.generation;
}

function getLastWrittenSeq(filePath, kind, id) {
  if (!filePath) return 0;
  return FILE_COORDINATION.get(path.resolve(filePath))?.lastWrittenSeq.get(`${kind}:${id}`) ?? 0;
}

function recordCommittedBatch(filePath, { sessions: sessionsMap, jobs: jobsMap, tasks: tasksMap }, merged) {
  if (!filePath) return;
  const { lastWrittenSeq } = getFileCoordination(filePath);
  for (const [id, entry] of sessionsMap.entries()) {
    const key = `session:${id}`;
    if (entry.seq > (lastWrittenSeq.get(key) ?? 0)) {
      lastWrittenSeq.set(key, entry.seq);
    }
  }
  for (const [id, patch] of jobsMap.entries()) {
    const key = `job:${id}`;
    if (patch.seq > (lastWrittenSeq.get(key) ?? 0)) {
      lastWrittenSeq.set(key, patch.seq);
    }
  }
  for (const [id, entry] of tasksMap.entries()) {
    const key = `task:${id}`;
    if (entry.seq > (lastWrittenSeq.get(key) ?? 0)) {
      lastWrittenSeq.set(key, entry.seq);
    }
  }
  const liveKeys = new Set();
  for (const session of merged.sessions) liveKeys.add(`session:${session.session_id}`);
  for (const job of merged.jobs) liveKeys.add(`job:${job.job_id}`);
  for (const task of merged.tasks) liveKeys.add(`task:${task.task_id}`);
  for (const key of lastWrittenSeq.keys()) {
    if (!liveKeys.has(key)) lastWrittenSeq.delete(key);
  }
}

async function withFileLock(filePath, fn) {
  const key = path.resolve(filePath);
  const previous = FILE_WRITE_LOCKS.get(key) ?? Promise.resolve();
  let release;
  const current = new Promise((resolve) => {
    release = resolve;
  });
  const tail = previous.then(() => current);
  FILE_WRITE_LOCKS.set(key, tail);
  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (FILE_WRITE_LOCKS.get(key) === tail) {
      FILE_WRITE_LOCKS.delete(key);
    }
  }
}

function isProtectedRecord(entry) {
  return !TERMINAL_STATES.has(entry.state) || entry.cleanup_pending === true;
}

function pruneCollection(collection, maxTerminal) {
  if (maxTerminal === null || collection.length <= maxTerminal) return collection;
  const prunable = [];
  for (let i = 0; i < collection.length; i += 1) {
    if (!isProtectedRecord(collection[i])) {
      prunable.push({ index: i, updatedAt: collection[i].updated_at_ms });
    }
  }
  const excess = prunable.length - maxTerminal;
  if (excess <= 0) return collection;
  prunable.sort((a, b) => a.updatedAt - b.updatedAt || a.index - b.index);
  const dropIndices = new Set();
  for (let i = 0; i < excess; i += 1) {
    dropIndices.add(prunable[i].index);
  }
  return collection.filter((_, index) => !dropIndices.has(index));
}

function indexCollection(collection, key) {
  const index = new Map();
  for (let i = 0; i < collection.length; i += 1) {
    index.set(collection[i][key], i);
  }
  return index;
}

function mergeJobPatch(diskJob, patch) {
  const cleanupPending =
    diskJob?.cleanup_pending === true || patch.record.cleanup_pending === true;
  const resolvedReason =
    patch.explicitReason ??
    (cleanupPending ? (diskJob?.reason ?? patch.record.reason ?? null) : patch.record.reason);
  const merged = { ...patch.record, reason: resolvedReason };
  if (cleanupPending) {
    merged.cleanup_pending = true;
  } else {
    delete merged.cleanup_pending;
  }
  return merged;
}

function upsertWithIndex(collection, indexMap, key, value) {
  const existingIndex = indexMap.get(value[key]);
  if (existingIndex === undefined) {
    indexMap.set(value[key], collection.length);
    collection.push(value);
  } else {
    collection[existingIndex] = value;
  }
}

export class RuntimeLedgerAdapter {
  constructor({
    device_id,
    persistDir = null,
    receiptEmitter = emitNotionBridgeReceipt,
    maxTerminalPerCollection = DEFAULT_MAX_TERMINAL_PER_COLLECTION,
    pretty = false,
    onError = null,
    retryBaseDelayMs = DEFAULT_RETRY_BASE_DELAY_MS,
    retryMaxDelayMs = DEFAULT_RETRY_MAX_DELAY_MS,
    maxRetryAttempts = DEFAULT_MAX_RETRY_ATTEMPTS,
  } = {}) {
    this.device_id = device_id;
    this.persistDir = persistDir ? ensureStateDir(persistDir) : null;
    this.file = this.persistDir ? path.join(this.persistDir, STATE_FILE) : null;
    this.receiptEmitter = typeof receiptEmitter === 'function' ? receiptEmitter : null;
    this.maxTerminalPerCollection = normalizeRetentionCap(maxTerminalPerCollection);
    this.pretty = pretty === true;
    this.onError = typeof onError === 'function' ? onError : null;
    this.retryBaseDelayMs = normalizePositiveInt(retryBaseDelayMs, DEFAULT_RETRY_BASE_DELAY_MS);
    this.retryMaxDelayMs = Math.max(
      this.retryBaseDelayMs,
      normalizePositiveInt(retryMaxDelayMs, DEFAULT_RETRY_MAX_DELAY_MS)
    );
    this.maxRetryAttempts = normalizeNonNegativeInt(maxRetryAttempts, DEFAULT_MAX_RETRY_ATTEMPTS);
    this._pendingSessions = new Map();
    this._pendingJobs = new Map();
    this._pendingTasks = new Map();
    this._inFlightBatch = null;
    this._scheduled = false;
    this._flushPromise = null;
    this._lastFlushError = null;
    this._retryTimer = null;
    this._retryAttempts = 0;
    this._generation = 0;
    this._writeSeq = 0;
    this._disposed = false;
    this._sessionIndex = new Map();
    this._jobIndex = new Map();
    this._taskIndex = new Map();
    this.state = this._load();
    this._rebuildIndexes();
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

  _rebuildIndexes() {
    this._sessionIndex = indexCollection(this.state.sessions, 'session_id');
    this._jobIndex = indexCollection(this.state.jobs, 'job_id');
    this._taskIndex = indexCollection(this.state.tasks, 'task_id');
  }

  _load() {
    if (!this.file || !fs.existsSync(this.file)) return this._empty();
    return parseRuntimeLedger(fs.readFileSync(this.file, 'utf8'), this.device_id);
  }

  async _loadAsync() {
    if (!this.file) return this._empty();
    try {
      const raw = await fsp.readFile(this.file, 'utf8');
      return parseRuntimeLedger(raw, this.device_id);
    } catch (err) {
      if (err && err.code === 'ENOENT') return this._empty();
      throw err;
    }
  }

  reload() {
    const loaded = this._load();
    this.state = this._applyBatch(
      loaded,
      this._pendingSessions,
      this._pendingJobs,
      this._pendingTasks
    );
    this._rebuildIndexes();
    return this.state;
  }

  _hasPending() {
    return (
      this._pendingSessions.size > 0 ||
      this._pendingJobs.size > 0 ||
      this._pendingTasks.size > 0
    );
  }

  _serialize(snapshot) {
    return this.pretty ? `${JSON.stringify(snapshot, null, 2)}\n` : `${JSON.stringify(snapshot)}\n`;
  }

  _nextTempPath() {
    this._writeSeq += 1;
    return `${this.file}.tmp-${process.pid}-${this._writeSeq}-${crypto.randomUUID()}`;
  }

  _applyBatch(base, sessionsMap, jobsMap, tasksMap) {
    const sessions = [...base.sessions];
    const jobs = [...base.jobs];
    const tasks = [...base.tasks];
    const sessionIdx = indexCollection(sessions, 'session_id');
    const jobIdx = indexCollection(jobs, 'job_id');
    const taskIdx = indexCollection(tasks, 'task_id');

    for (const [sessionId, entry] of sessionsMap.entries()) {
      if (
        sessionIdx.has(sessionId) &&
        getLastWrittenSeq(this.file, 'session', sessionId) > entry.seq
      ) {
        continue;
      }
      upsertWithIndex(sessions, sessionIdx, 'session_id', entry.record);
    }
    for (const [jobId, patch] of jobsMap.entries()) {
      const existingIdx = jobIdx.get(jobId);
      if (existingIdx !== undefined && getLastWrittenSeq(this.file, 'job', jobId) > patch.seq) {
        continue;
      }
      const diskJob = existingIdx === undefined ? null : jobs[existingIdx];
      const merged = mergeJobPatch(diskJob, patch);
      upsertWithIndex(jobs, jobIdx, 'job_id', merged);
    }
    for (const [taskId, entry] of tasksMap.entries()) {
      if (taskIdx.has(taskId) && getLastWrittenSeq(this.file, 'task', taskId) > entry.seq) {
        continue;
      }
      upsertWithIndex(tasks, taskIdx, 'task_id', entry.record);
    }

    return {
      schema_version: 1,
      device_id: this.device_id,
      sessions: pruneCollection(sessions, this.maxTerminalPerCollection),
      jobs: pruneCollection(jobs, this.maxTerminalPerCollection),
      tasks: pruneCollection(tasks, this.maxTerminalPerCollection),
    };
  }

  _restoreBatch(sessionsMap, jobsMap, tasksMap) {
    for (const [id, record] of sessionsMap.entries()) {
      if (!this._pendingSessions.has(id)) this._pendingSessions.set(id, record);
    }
    for (const [id, patch] of jobsMap.entries()) {
      if (!this._pendingJobs.has(id)) this._pendingJobs.set(id, patch);
    }
    for (const [id, record] of tasksMap.entries()) {
      if (!this._pendingTasks.has(id)) this._pendingTasks.set(id, record);
    }
  }

  _clearRetryTimer() {
    if (this._retryTimer) {
      clearTimeout(this._retryTimer);
      this._retryTimer = null;
    }
  }

  _scheduleRetry() {
    if (!this.file || this._disposed || !this._hasPending() || this._retryTimer) return;
    if (this._retryAttempts >= this.maxRetryAttempts) return;
    const delay = Math.min(
      this.retryBaseDelayMs * 2 ** this._retryAttempts,
      this.retryMaxDelayMs
    );
    this._retryAttempts += 1;
    this._retryTimer = setTimeout(() => {
      this._retryTimer = null;
      if (this._disposed || !this._hasPending()) return;
      this._scheduleFlush();
    }, delay);
    this._retryTimer.unref?.();
  }

  _scheduleFlush() {
    if (!this.file || this._disposed || this._scheduled || this._flushPromise) return;
    this._clearRetryTimer();
    this._scheduled = true;
    queueMicrotask(() => {
      this._scheduled = false;
      if (this._disposed || !this._hasPending()) return;
      this._runFlushLoop().catch((err) => {
        this._lastFlushError = err;
        this.onError?.(err);
      });
    });
  }

  _runFlushLoop() {
    if (this._flushPromise) return this._flushPromise;
    this._flushPromise = this._drainAsync().finally(() => {
      this._flushPromise = null;
    });
    return this._flushPromise;
  }

  async _drainAsync() {
    while (this._hasPending() && !this._disposed) {
      const gen = this._generation;
      const batchSessions = this._pendingSessions;
      const batchJobs = this._pendingJobs;
      const batchTasks = this._pendingTasks;
      this._pendingSessions = new Map();
      this._pendingJobs = new Map();
      this._pendingTasks = new Map();
      const inFlight = {
        sessions: batchSessions,
        jobs: batchJobs,
        tasks: batchTasks,
      };
      this._inFlightBatch = inFlight;
      try {
        await this._flushBatchAsync(batchSessions, batchJobs, batchTasks, gen);
        if (!this._disposed && this._generation === gen) {
          this._lastFlushError = null;
          this._retryAttempts = 0;
          this._clearRetryTimer();
        }
      } catch (err) {
        if (!this._disposed && this._generation === gen) {
          this._restoreBatch(batchSessions, batchJobs, batchTasks);
          this._scheduleRetry();
          throw err;
        }
      } finally {
        if (this._inFlightBatch === inFlight) {
          this._inFlightBatch = null;
        }
      }
    }
  }

  async _flushBatchAsync(batchSessions, batchJobs, batchTasks, gen = this._generation) {
    if (!this.file || this._disposed || this._generation !== gen) return;
    await withFileLock(this.file, async () => {
      while (!this._disposed && this._generation === gen) {
        const fileGen = getFileGeneration(this.file);
        const diskState = await this._loadAsync();
        if (this._disposed || this._generation !== gen) return;
        if (getFileGeneration(this.file) !== fileGen) continue;

        const merged = this._applyBatch(diskState, batchSessions, batchJobs, batchTasks);
        const payload = this._serialize(merged);
        const batch = {
          sessions: batchSessions,
          jobs: batchJobs,
          tasks: batchTasks,
        };
        const committed = await this._writeAtomicAsync({
          payload,
          gen,
          fileGen,
          batch,
          merged,
        });
        if (this._disposed || this._generation !== gen) return;
        if (!committed) continue;

        // Preserve any newer patches queued while awaiting disk I/O in this.state.
        this.state = this._hasPending()
          ? this._applyBatch(merged, this._pendingSessions, this._pendingJobs, this._pendingTasks)
          : merged;
        this._rebuildIndexes();
        return;
      }
    });
  }

  async _writeAtomicAsync({ payload, gen, fileGen, batch, merged }) {
    if (!this.file || this._disposed || this._generation !== gen) return false;
    if (getFileGeneration(this.file) !== fileGen) return false;
    const tmp = this._nextTempPath();
    try {
      await fsp.writeFile(tmp, payload, { mode: 0o600, flag: 'wx' });
      if (
        this._disposed ||
        this._generation !== gen ||
        getFileGeneration(this.file) !== fileGen
      ) {
        await fsp.unlink(tmp).catch(() => {
          // Best-effort cleanup of superseded temp file.
        });
        return false;
      }
      // Synchronous rename serializes atomically with flushSync()/dispose()
      // across all adapters sharing this ledger file.
      fs.renameSync(tmp, this.file);
      bumpFileGeneration(this.file);
      recordCommittedBatch(this.file, batch, merged);
    } catch (err) {
      await fsp.unlink(tmp).catch(() => {
        // Best-effort cleanup on failed write/rename.
      });
      if (this._disposed || this._generation !== gen) return false;
      if (getFileGeneration(this.file) !== fileGen) return false;
      throw err;
    }
    if (this._disposed || this._generation !== gen) return true;
    try {
      const dirHandle = await fsp.open(this.persistDir, 'r');
      try {
        await dirHandle.sync();
      } finally {
        await dirHandle.close();
      }
    } catch {
      // Best effort on filesystems that cannot fsync directories.
    }
    return true;
  }

  _writeAtomicSync(payload) {
    if (!this.file) return;
    const tmp = this._nextTempPath();
    try {
      fs.writeFileSync(tmp, payload, { mode: 0o600, flag: 'wx' });
      fs.renameSync(tmp, this.file);
    } catch (err) {
      try {
        fs.unlinkSync(tmp);
      } catch {
        // Best-effort cleanup on failed sync write/rename.
      }
      throw err;
    }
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

  async flush() {
    if (!this.file) return;
    this._scheduled = false;
    this._clearRetryTimer();
    while (this._flushPromise || (this._hasPending() && !this._disposed)) {
      if (this._flushPromise) {
        await this._flushPromise;
      } else {
        await this._runFlushLoop();
      }
    }
  }

  flushSync({ close = false } = {}) {
    this._generation += 1;
    this._scheduled = false;
    this._clearRetryTimer();
    if (this._inFlightBatch) {
      this._restoreBatch(
        this._inFlightBatch.sessions,
        this._inFlightBatch.jobs,
        this._inFlightBatch.tasks
      );
      this._inFlightBatch = null;
    }
    try {
      if (!this.file || !this._hasPending()) return;
      const batchSessions = this._pendingSessions;
      const batchJobs = this._pendingJobs;
      const batchTasks = this._pendingTasks;
      this._pendingSessions = new Map();
      this._pendingJobs = new Map();
      this._pendingTasks = new Map();
      try {
        const diskState = this._load();
        const merged = this._applyBatch(diskState, batchSessions, batchJobs, batchTasks);
        this._writeAtomicSync(this._serialize(merged));
        bumpFileGeneration(this.file);
        recordCommittedBatch(
          this.file,
          { sessions: batchSessions, jobs: batchJobs, tasks: batchTasks },
          merged
        );
        this.state = merged;
        this._rebuildIndexes();
        this._lastFlushError = null;
        this._retryAttempts = 0;
      } catch (err) {
        this._restoreBatch(batchSessions, batchJobs, batchTasks);
        throw err;
      }
    } finally {
      if (close) {
        this._disposed = true;
        this._clearRetryTimer();
      }
    }
  }

  dispose() {
    this.flushSync({ close: true });
  }

  recordSession(session) {
    if (!this.file || !session || this._disposed) return;
    const record = {
      session_id: session.session_id,
      cwd: session.cwd,
      state: cleanState(session.status || 'open', 'open'),
      updated_at_ms: nowMs(),
    };
    upsertWithIndex(this.state.sessions, this._sessionIndex, 'session_id', record);
    this._pendingSessions.set(record.session_id, { record, seq: nextMutationSeq() });
    this._scheduleFlush();
  }

  recordJob(job, reason = null) {
    if (!this.file || !job || this._disposed) return;
    const existingIdx = this._jobIndex.get(job.job_id);
    const previous = existingIdx === undefined ? null : this.state.jobs[existingIdx];
    const cleanupPending = previous?.cleanup_pending === true || job.cleanup_pending === true;
    const state = cleanState(job.state || 'running');
    const resolvedReason = reason ?? (cleanupPending ? (previous?.reason ?? null) : null);
    const record = {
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
    };
    upsertWithIndex(this.state.jobs, this._jobIndex, 'job_id', record);
    this._pendingJobs.set(record.job_id, { record, explicitReason: reason, seq: nextMutationSeq() });
    this._scheduleFlush();
    this.receiptEmitter?.({ kind: 'job', id: job.job_id, state, reason: resolvedReason });
  }

  recordTask(task) {
    if (!this.file || !task?.task_id || this._disposed) return;
    const sessionId = task.evidence?.session_id || task.session_id;
    if (typeof sessionId !== 'string' || !sessionId) {
      throw new Error('runtime ledger task requires a non-empty string session_id');
    }
    const status = TASK_STATE[task.status] || cleanState(task.status);
    const record = {
      task_id: task.task_id,
      session_id: sessionId,
      job_id: task.evidence?.job_id || task.job_id || null,
      agent_type: task.agent_type || null,
      cwd: task.cwd || null,
      state: status,
      reason: task.error || null,
      updated_at_ms: nowMs(),
    };
    upsertWithIndex(this.state.tasks, this._taskIndex, 'task_id', record);
    this._pendingTasks.set(record.task_id, { record, seq: nextMutationSeq() });
    this._scheduleFlush();
    this.receiptEmitter?.({
      kind: 'task',
      id: task.task_id,
      state: status,
      reason: task.error || null,
    });
  }
}
