import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const SCHEMA = 'commander.idempotency.v1';
const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MAX_ENTRIES = 1024;
const SENSITIVE_KEY_RE = /(authorization|password|secret|token|env(?:ironment)?|cookie)/i;
const SECRET_TEXT_PATTERNS = [
  [/Bearer\s+[A-Za-z0-9._\-+=/]+/gi, 'Bearer [REDACTED]'],
  [/ghp_[A-Za-z0-9]{20,}/g, '[REDACTED_GITHUB]'],
  [/github_pat_[A-Za-z0-9_]{20,}/g, '[REDACTED_GITHUB]'],
  [/sk-[A-Za-z0-9]{10,}/g, '[REDACTED_KEY]'],
  [/AKIA[0-9A-Z]{16}/g, '[REDACTED_AWS]'],
  [/(?:password|token|secret|api[_-]?key)\s*[:=]\s*\S+/gi, '[REDACTED_ASSIGNMENT]'],
];

export class IdempotencyConflictError extends Error {
  constructor() {
    super('idempotency identity was already used for a different request');
    this.name = 'IdempotencyConflictError';
    this.code = 'IDEMPOTENCY_CONFLICT';
  }
}

function keyDigest(key) {
  return crypto.createHash('sha256').update(String(key)).digest('hex');
}

function redactString(value) {
  let out = String(value);
  for (const [pattern, replacement] of SECRET_TEXT_PATTERNS) out = out.replace(pattern, replacement);
  return out;
}

function persistedCopy(value, key = '') {
  if (key === 'content') return [];
  if (SENSITIVE_KEY_RE.test(key)) return '[REDACTED]';
  if (typeof value === 'string') {
    if (key === 'stdout' || key === 'stderr') return value ? '[REDACTED_CACHED_OUTPUT]' : '';
    return redactString(value);
  }
  if (Array.isArray(value)) return value.map((item) => persistedCopy(item));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, persistedCopy(v, k)]));
  }
  return value;
}

function clone(value) {
  return value == null ? value : structuredClone(value);
}

function validateEntry(entry, errorMessage) {
  if (
    !entry ||
    typeof entry !== 'object' ||
    !/^[0-9a-f]{64}$/.test(entry.key_digest || '') ||
    !/^[0-9a-f]{64}$/.test(entry.fingerprint || '') ||
    typeof entry.created_at_ms !== 'number' ||
    !Number.isFinite(entry.created_at_ms) ||
    typeof entry.expires_at_ms !== 'number' ||
    !Number.isFinite(entry.expires_at_ms)
  ) {
    throw new Error(errorMessage);
  }
}

function toPersistedRecord(entry, includeSchema = false) {
  const record = {
    key_digest: entry.key_digest,
    fingerprint: entry.fingerprint,
    created_at_ms: entry.created_at_ms,
    expires_at_ms: entry.expires_at_ms,
    result: entry.persisted_result,
  };
  return includeSchema ? { schema: SCHEMA, ...record } : record;
}

export class IdempotencyStore {
  constructor({
    filePath = null,
    ttlMs = DEFAULT_TTL_MS,
    maxEntries = DEFAULT_MAX_ENTRIES,
    compactThreshold = maxEntries,
    now = Date.now,
  } = {}) {
    if (!Number.isInteger(ttlMs) || ttlMs <= 0) throw new Error('ttlMs must be a positive integer');
    if (!Number.isInteger(maxEntries) || maxEntries <= 0) throw new Error('maxEntries must be a positive integer');
    if (!Number.isInteger(compactThreshold) || compactThreshold <= 0) {
      throw new Error('compactThreshold must be a positive integer');
    }
    this.filePath = filePath;
    this.journalPath = filePath ? `${filePath}.wal` : null;
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.compactThreshold = compactThreshold;
    this.now = now;
    this.entries = new Map();
    this._journalEntries = 0;
    this._dirReady = false;
    this._snapshotReady = false;
    this._earliestExpiresAtMs = Infinity;
    this._lastCreatedAtMs = -Infinity;
    this._ioQueue = Promise.resolve();
    this._load();
  }

  _load() {
    if (!this.filePath) return;
    this._loadSnapshot();
    this._loadJournal();
    this._pruneExpired();
    this._resortEntries();
    this._evictExcess();
  }

  _loadSnapshot() {
    if (!fs.existsSync(this.filePath)) return;
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
    } catch {
      throw new Error('idempotency store is malformed');
    }
    if (parsed?.schema !== SCHEMA || !Array.isArray(parsed.entries)) {
      throw new Error('idempotency store schema is invalid');
    }
    for (const entry of parsed.entries) {
      validateEntry(entry, 'idempotency store entry is invalid');
      this.entries.set(entry.key_digest, {
        key_digest: entry.key_digest,
        fingerprint: entry.fingerprint,
        created_at_ms: entry.created_at_ms,
        expires_at_ms: entry.expires_at_ms,
        result: entry.result,
        persisted_result: persistedCopy(entry.result),
        persisted_redacted: true,
      });
    }
    this._snapshotReady = true;
    this._dirReady = true;
  }

  _loadJournal() {
    if (!this.journalPath || !fs.existsSync(this.journalPath)) return;
    const raw = fs.readFileSync(this.journalPath, 'utf8');
    if (raw.length === 0) return;
    if (!raw.endsWith('\n')) {
      throw new Error('idempotency journal is truncated');
    }
    const lines = raw.slice(0, -1).split('\n');
    for (const line of lines) {
      if (line.length === 0) {
        throw new Error('idempotency journal is malformed');
      }
      let record;
      try {
        record = JSON.parse(line);
      } catch {
        throw new Error('idempotency journal is malformed');
      }
      if (record?.schema !== SCHEMA) {
        throw new Error('idempotency journal schema is invalid');
      }
      validateEntry(record, 'idempotency journal entry is invalid');
      this.entries.set(record.key_digest, {
        key_digest: record.key_digest,
        fingerprint: record.fingerprint,
        created_at_ms: record.created_at_ms,
        expires_at_ms: record.expires_at_ms,
        result: record.result,
        persisted_result: persistedCopy(record.result),
        persisted_redacted: true,
      });
    }
    this._journalEntries = lines.length;
    this._dirReady = true;
  }

  _recomputeTracking() {
    let earliest = Infinity;
    let lastCreated = -Infinity;
    for (const entry of this.entries.values()) {
      if (entry.expires_at_ms < earliest) earliest = entry.expires_at_ms;
      if (entry.created_at_ms > lastCreated) lastCreated = entry.created_at_ms;
    }
    this._earliestExpiresAtMs = earliest;
    this._lastCreatedAtMs = lastCreated;
  }

  _resortEntries() {
    const ordered = [...this.entries.entries()].sort((a, b) => a[1].created_at_ms - b[1].created_at_ms);
    this.entries.clear();
    let earliest = Infinity;
    let lastCreated = -Infinity;
    for (const [key, entry] of ordered) {
      this.entries.set(key, entry);
      if (entry.expires_at_ms < earliest) earliest = entry.expires_at_ms;
      if (entry.created_at_ms > lastCreated) lastCreated = entry.created_at_ms;
    }
    this._earliestExpiresAtMs = earliest;
    this._lastCreatedAtMs = lastCreated;
  }

  _pruneExpired(now = this.now()) {
    let earliest = Infinity;
    let lastCreated = -Infinity;
    for (const [key, entry] of this.entries) {
      if (!(entry.expires_at_ms > now)) {
        this.entries.delete(key);
      } else {
        if (entry.expires_at_ms < earliest) earliest = entry.expires_at_ms;
        if (entry.created_at_ms > lastCreated) lastCreated = entry.created_at_ms;
      }
    }
    this._earliestExpiresAtMs = earliest;
    this._lastCreatedAtMs = lastCreated;
  }

  _evictExcess() {
    let evicted = null;
    while (this.entries.size > this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      evicted = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
    }
    if (this.entries.size === 0) {
      this._earliestExpiresAtMs = Infinity;
      this._lastCreatedAtMs = -Infinity;
    }
    return evicted;
  }

  _pruneAll(now = this.now()) {
    this._pruneExpired(now);
    this._evictExcess();
  }

  _putInMemory(identityKey, fingerprint, result) {
    const now = this.now();
    const digest = keyDigest(identityKey);
    let existing = this.entries.get(digest);
    if (existing && !(existing.expires_at_ms > now)) {
      this.entries.delete(digest);
      existing = undefined;
      if (this.entries.size === 0) {
        this._earliestExpiresAtMs = Infinity;
        this._lastCreatedAtMs = -Infinity;
      }
    }
    if (existing && existing.fingerprint !== fingerprint) throw new IdempotencyConflictError();
    const entry = {
      key_digest: digest,
      fingerprint,
      created_at_ms: existing?.created_at_ms ?? now,
      expires_at_ms: now + this.ttlMs,
      result: clone(result),
      persisted_result: this.filePath ? persistedCopy(result) : null,
      persisted_redacted: false,
    };
    this.entries.set(digest, entry);
    if (!existing) {
      if (now >= this._lastCreatedAtMs) {
        this._lastCreatedAtMs = now;
      } else {
        this._resortEntries();
      }
    }
    if (entry.expires_at_ms < this._earliestExpiresAtMs) {
      this._earliestExpiresAtMs = entry.expires_at_ms;
    }
    if (now >= this._earliestExpiresAtMs) {
      this._pruneExpired(now);
    }
    const evictedEntry = this._evictExcess();
    return { digest, entry, previousEntry: existing, evictedEntry };
  }

  _rollbackEntry(digest, previousEntry, evictedEntry) {
    if (previousEntry) {
      this.entries.set(digest, previousEntry);
      this._recomputeTracking();
      return;
    }
    this.entries.delete(digest);
    if (evictedEntry && this.entries.size < this.maxEntries && !this.entries.has(evictedEntry.key_digest)) {
      this.entries.set(evictedEntry.key_digest, evictedEntry);
      this._resortEntries();
      return;
    }
    this._recomputeTracking();
  }

  _enqueueIo(task) {
    const run = this._ioQueue.then(task, task);
    this._ioQueue = run.catch(() => undefined);
    return run;
  }

  _ensureDirSync() {
    if (this._dirReady) return;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    this._dirReady = true;
  }

  _writeSnapshotSync(entries) {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    this._dirReady = true;
    const payload = `${JSON.stringify({ schema: SCHEMA, entries })}\n`;
    const tmp = `${this.filePath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    fs.writeFileSync(tmp, payload, { mode: 0o600 });
    fs.renameSync(tmp, this.filePath);
    this._snapshotReady = true;
  }

  _ensureBaseSnapshotSync() {
    if (this._snapshotReady) return;
    if (fs.existsSync(this.filePath)) {
      this._snapshotReady = true;
      return;
    }
    this._writeSnapshotSync([]);
  }

  _appendJournalSync(entry) {
    this._ensureDirSync();
    this._ensureBaseSnapshotSync();
    const line = `${JSON.stringify(toPersistedRecord(entry, true))}\n`;
    fs.appendFileSync(this.journalPath, line, { mode: 0o600 });
    this._journalEntries += 1;
    if (this._journalEntries >= this.compactThreshold) {
      this._compactSync();
    }
  }

  _compactSync() {
    const entries = [...this.entries.values()].map((entry) => toPersistedRecord(entry, false));
    this._writeSnapshotSync(entries);
    if (this.journalPath) {
      fs.rmSync(this.journalPath, { force: true });
    }
    this._journalEntries = 0;
  }

  async _ensureDirAsync() {
    if (this._dirReady) return;
    await fs.promises.mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    this._dirReady = true;
  }

  async _writeSnapshotAsync(entries) {
    await fs.promises.mkdir(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    this._dirReady = true;
    const payload = `${JSON.stringify({ schema: SCHEMA, entries })}\n`;
    const tmp = `${this.filePath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    try {
      await fs.promises.writeFile(tmp, payload, { mode: 0o600 });
      await fs.promises.rename(tmp, this.filePath);
    } catch (err) {
      await fs.promises.rm(tmp, { force: true }).catch(() => undefined);
      throw err;
    }
    this._snapshotReady = true;
  }

  async _ensureBaseSnapshotAsync() {
    if (this._snapshotReady) return;
    try {
      await fs.promises.access(this.filePath);
      this._snapshotReady = true;
      return;
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
    await this._writeSnapshotAsync([]);
  }

  async _appendJournalAsync(entry, onAppended) {
    await this._ensureDirAsync();
    await this._ensureBaseSnapshotAsync();
    const line = `${JSON.stringify(toPersistedRecord(entry, true))}\n`;
    await fs.promises.appendFile(this.journalPath, line, { mode: 0o600 });
    onAppended();
    this._journalEntries += 1;
    if (this._journalEntries >= this.compactThreshold) {
      this._pruneAll();
      await this._compactAsyncBody();
    }
  }

  async _compactAsyncBody() {
    const entries = [...this.entries.values()].map((entry) => toPersistedRecord(entry, false));
    await this._writeSnapshotAsync(entries);
    if (this.journalPath) {
      await fs.promises.rm(this.journalPath, { force: true });
    }
    this._journalEntries = 0;
  }

  compact() {
    this._pruneAll();
    if (!this.filePath) return;
    if (this._journalEntries === 0 && !fs.existsSync(this.journalPath)) return;
    this._compactSync();
  }

  async compactAsync() {
    if (!this.filePath) {
      this._pruneAll();
      return;
    }
    return this._enqueueIo(async () => {
      this._pruneAll();
      if (this._journalEntries === 0) {
        try {
          await fs.promises.access(this.journalPath);
        } catch (err) {
          if (err?.code === 'ENOENT') return;
          throw err;
        }
      }
      await this._compactAsyncBody();
    });
  }

  flush() {
    return this._ioQueue;
  }

  get(identityKey, fingerprint) {
    const now = this.now();
    const digest = keyDigest(identityKey);
    const entry = this.entries.get(digest);
    if (!entry) return null;
    if (!(entry.expires_at_ms > now)) {
      this.entries.delete(digest);
      if (this.entries.size === 0) {
        this._earliestExpiresAtMs = Infinity;
        this._lastCreatedAtMs = -Infinity;
      }
      return null;
    }
    if (entry.fingerprint !== fingerprint) throw new IdempotencyConflictError();
    return { result: clone(entry.result), persisted_redacted: entry.persisted_redacted === true };
  }

  put(identityKey, fingerprint, result) {
    const { entry } = this._putInMemory(identityKey, fingerprint, result);
    if (this.filePath) {
      this._appendJournalSync(entry);
    }
    return clone(result);
  }

  async putAsync(identityKey, fingerprint, result) {
    const { digest, entry, previousEntry, evictedEntry } = this._putInMemory(identityKey, fingerprint, result);
    if (!this.filePath) return undefined;
    let appended = false;
    try {
      await this._enqueueIo(() =>
        this._appendJournalAsync(entry, () => {
          appended = true;
        })
      );
    } catch (err) {
      if (!appended && this.entries.get(digest) === entry) {
        this._rollbackEntry(digest, previousEntry, evictedEntry);
      }
      throw err;
    }
    return undefined;
  }

  size() {
    this._pruneExpired();
    return this.entries.size;
  }
}

export const IDEMPOTENCY_DEFAULT_TTL_MS = DEFAULT_TTL_MS;
export const IDEMPOTENCY_DEFAULT_MAX_ENTRIES = DEFAULT_MAX_ENTRIES;
