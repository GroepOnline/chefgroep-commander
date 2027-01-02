import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createSession, makeAddress, newId } from '../../protocol/src/index.js';
import { AffinityError, assertDeviceAffinity } from './address.js';
import { buildChildEnv } from './env.js';
import { ensureStateDir } from './paths.js';

const STATE_FILE = 'sessions.json';
const DEFAULT_MAX_SESSIONS = 1000;
const FILE_WRITE_LOCKS = new Map();
const PENDING_STORES = new Map();

function trackPendingStore(filePath, store) {
  if (!filePath) return;
  const key = path.resolve(filePath);
  let set = PENDING_STORES.get(key);
  if (!set) {
    set = new Set();
    PENDING_STORES.set(key, set);
  }
  set.add(store);
}

function untrackPendingStore(filePath, store) {
  if (!filePath) return;
  const key = path.resolve(filePath);
  const set = PENDING_STORES.get(key);
  if (!set) return;
  set.delete(store);
  if (set.size === 0) PENDING_STORES.delete(key);
}

function flushPendingStoresForFile(filePath, excludeStore = null) {
  if (!filePath) return;
  const key = path.resolve(filePath);
  const set = PENDING_STORES.get(key);
  if (!set || set.size === 0) return;
  for (const store of [...set]) {
    if (store !== excludeStore) {
      store.flushSync();
    }
  }
}

function requireEnvOverlay(value, name) {
  if (value == null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new TypeError(`${name} must be an object`);
  }
  return value;
}

function normalizeMaxSessions(value) {
  if (value === null || value === Infinity) return null;
  if (Number.isInteger(value) && value > 0) return value;
  return DEFAULT_MAX_SESSIONS;
}

function normalizeTtlMs(value) {
  if (value === null || value === undefined) return null;
  return Number.isFinite(value) && value > 0 ? value : null;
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

function hasEnvOverlayChanges(existingOverlay, nextOverlay) {
  for (const [key, value] of Object.entries(nextOverlay)) {
    if (!Object.hasOwn(existingOverlay, key) || existingOverlay[key] !== value) {
      return true;
    }
  }
  return false;
}

/**
 * Durable session table: cwd + env overlay, keyed by device_id/session_id.
 * Live processes are NOT stored here. Overlay values stay private to this store.
 */
export class SessionStore {
  constructor({
    device_id,
    host = 'local',
    persistDir = null,
    maxSessions = DEFAULT_MAX_SESSIONS,
    ttlMs = null,
    now = Date.now,
    onError = null,
  } = {}) {
    this.device_id = device_id || newId('dev');
    this.host = host;
    this.persistDir = persistDir ? ensureStateDir(persistDir) : null;
    this.file = this.persistDir ? path.join(this.persistDir, STATE_FILE) : null;
    this.maxSessions = normalizeMaxSessions(maxSessions);
    this.ttlMs = normalizeTtlMs(ttlMs);
    this._now = typeof now === 'function' ? now : Date.now;
    this.onError = typeof onError === 'function' ? onError : null;
    this.sessions = new Map();
    this._lastAccessed = new Map();
    this._dirty = false;
    this._inFlight = false;
    this._scheduled = false;
    this._flushPromise = null;
    this._lastFlushError = null;
    this._generation = 0;
    this._writeSeq = 0;
    this._disposed = false;
    if (this.persistDir) this._load();
  }

  open({ device_id, session_id, cwd, envOverlay = {}, owner = null } = {}) {
    const dev = device_id || this.device_id;
    assertDeviceAffinity(dev, this.device_id);
    const sid = session_id || newId('ses');
    const normalizedEnvOverlay = requireEnvOverlay(envOverlay, 'envOverlay');
    makeAddress({ device_id: this.device_id, session_id: sid, job_id: 'job_placeholder' });

    const nowMs = this._now();
    const expiredEvicted = this._evictExpired(nowMs);
    const existing = this.sessions.get(sid);
    if (existing) {
      if (existing.device_id !== this.device_id) {
        throw new AffinityError('session cannot be resumed on another device');
      }
      let dirty = expiredEvicted;
      if (cwd && existing.cwd !== cwd) {
        existing.cwd = cwd;
        dirty = true;
      }
      if (hasEnvOverlayChanges(existing.env_overlay, normalizedEnvOverlay)) {
        existing.env_overlay = { ...existing.env_overlay, ...normalizedEnvOverlay };
        existing.env_keys = Object.keys(existing.env_overlay);
        dirty = true;
      }
      this._touchLru(sid, existing, nowMs);
      if (dirty) this._markDirty();
      return existing;
    }

    const overlay = { ...normalizedEnvOverlay };
    const record = {
      device_id: this.device_id,
      session_id: sid,
      cwd: cwd || process.cwd(),
      env_overlay: overlay,
      env_keys: Object.keys(overlay),
      owner,
      created_at: new Date(nowMs).toISOString(),
      status: 'open',
      host: this.host,
    };
    this.sessions.set(sid, record);
    this._lastAccessed.set(sid, nowMs);
    this._evictOverflow();
    this._markDirty();
    return record;
  }

  get({ device_id, session_id }) {
    if (!session_id) return null;
    assertDeviceAffinity(device_id || this.device_id, this.device_id);
    const record = this.sessions.get(session_id);
    if (!record) return null;
    if (record.device_id !== this.device_id) {
      throw new AffinityError('session cannot be resumed on another device');
    }
    const nowMs = this._now();
    if (this._isExpired(session_id, record, nowMs)) {
      this.sessions.delete(session_id);
      this._lastAccessed.delete(session_id);
      return null;
    }
    this._touchLru(session_id, record, nowMs);
    return record;
  }

  touchCwd(session_id, cwd) {
    const record = this.sessions.get(session_id);
    if (!record) return false;
    const nowMs = this._now();
    this._touchLru(session_id, record, nowMs);
    if (record.cwd === cwd) return true;
    record.cwd = cwd;
    this._markDirty();
    return true;
  }

  childEnv(session_id, extraOverlay = {}) {
    const record = this.sessions.get(session_id);
    const normalizedExtraOverlay = requireEnvOverlay(extraOverlay, 'extraOverlay');
    const baseOverlay = record?.env_overlay ? { ...record.env_overlay } : {};
    const overlay = { ...baseOverlay, ...normalizedExtraOverlay };
    return buildChildEnv(overlay);
  }

  protocolView(session_id) {
    const record = this.sessions.get(session_id);
    if (!record) return null;
    return createSession({
      device_id: record.device_id,
      session_id: record.session_id,
      cwd: record.cwd,
      env_keys: record.env_keys,
      owner: record.owner,
      created_at: record.created_at,
      status: record.status,
    });
  }

  async flush() {
    if (!this.file) return;
    this._scheduled = false;
    while (this._flushPromise || (this._dirty && !this._disposed)) {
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
    const shouldWrite = Boolean(this.file && (this._dirty || this._inFlight));
    try {
      if (!shouldWrite) return;
      this._dirty = false;
      try {
        this._writeAtomicSync(this._serialize());
        this._lastFlushError = null;
      } catch (err) {
        this._dirty = true;
        throw err;
      }
    } finally {
      if (close) {
        this._disposed = true;
      }
      if (!this._dirty) {
        untrackPendingStore(this.file, this);
      }
    }
  }

  _touchLru(session_id, record, nowMs = this._now()) {
    this.sessions.delete(session_id);
    this.sessions.set(session_id, record);
    this._lastAccessed.set(session_id, nowMs);
  }

  _isExpired(session_id, record, nowMs) {
    if (this.ttlMs === null) return false;
    const lastSeen = this._lastAccessed.get(session_id) ?? Date.parse(record.created_at);
    return Number.isFinite(lastSeen) && nowMs - lastSeen > this.ttlMs;
  }

  _evictExpired(nowMs = this._now()) {
    if (this.ttlMs === null) return false;
    let evicted = false;
    for (const [sid, rec] of this.sessions.entries()) {
      if (this._isExpired(sid, rec, nowMs)) {
        this.sessions.delete(sid);
        this._lastAccessed.delete(sid);
        evicted = true;
      }
    }
    return evicted;
  }

  _evictOverflow() {
    if (this.maxSessions === null) return false;
    let evicted = false;
    while (this.sessions.size > this.maxSessions) {
      const oldestKey = this.sessions.keys().next().value;
      this.sessions.delete(oldestKey);
      this._lastAccessed.delete(oldestKey);
      evicted = true;
    }
    return evicted;
  }

  _serialize() {
    const payload = {
      device_id: this.device_id,
      host: this.host,
      sessions: Object.fromEntries(this.sessions),
    };
    return `${JSON.stringify(payload)}\n`;
  }

  _nextTempPath() {
    this._writeSeq += 1;
    return `${this.file}.tmp-${process.pid}-${this._writeSeq}-${crypto.randomUUID()}`;
  }

  _markDirty() {
    if (!this.file || this._disposed) return;
    this._dirty = true;
    trackPendingStore(this.file, this);
    this._scheduleFlush();
  }

  _scheduleFlush() {
    if (!this.file || this._disposed || this._scheduled || this._flushPromise) return;
    this._scheduled = true;
    queueMicrotask(() => {
      this._scheduled = false;
      if (this._disposed || !this._dirty) return;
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
    while (this._dirty && !this._disposed) {
      const gen = this._generation;
      this._dirty = false;
      const payload = this._serialize();
      this._inFlight = true;
      try {
        await this._writeAtomicAsync(payload, gen);
        if (!this._disposed && this._generation === gen) {
          this._lastFlushError = null;
        }
      } catch (err) {
        if (!this._disposed && this._generation === gen) {
          this._dirty = true;
          throw err;
        }
      } finally {
        this._inFlight = false;
      }
    }
    if (!this._dirty && !this._inFlight) {
      untrackPendingStore(this.file, this);
    }
  }

  async _writeAtomicAsync(payload, gen) {
    if (!this.file || this._disposed || this._generation !== gen) return false;
    return withFileLock(this.file, async () => {
      if (!this.file || this._disposed || this._generation !== gen) return false;
      const tmp = this._nextTempPath();
      try {
        await fsp.writeFile(tmp, payload, { mode: 0o600, flag: 'wx' });
        if (this._disposed || this._generation !== gen) {
          await fsp.unlink(tmp).catch(() => {
            // Best-effort cleanup of superseded temp file.
          });
          return false;
        }
        // Synchronous rename serializes atomically with flushSync().
        fs.renameSync(tmp, this.file);
      } catch (err) {
        await fsp.unlink(tmp).catch(() => {
          // Best-effort cleanup on failed write/rename.
        });
        if (this._disposed || this._generation !== gen) return false;
        throw err;
      }
      return true;
    });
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
  }

  _load() {
    if (!this.file) return;
    flushPendingStoresForFile(this.file, this);
    if (!fs.existsSync(this.file)) return;
    const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
    if (raw.device_id && raw.device_id !== this.device_id) {
      throw new AffinityError(
        `persisted sessions belong to ${raw.device_id}, not ${this.device_id}`,
      );
    }
    const nowMs = this._now();
    for (const [sid, rec] of Object.entries(raw.sessions || {})) {
      this.sessions.set(sid, rec);
      const parsedCreated = Date.parse(rec?.created_at);
      this._lastAccessed.set(sid, Number.isFinite(parsedCreated) ? parsedCreated : nowMs);
    }
    this._evictExpired(nowMs);
    this._evictOverflow();
  }
}
