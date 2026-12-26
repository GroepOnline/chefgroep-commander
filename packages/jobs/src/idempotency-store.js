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
  #journalEntries = 0;
  #dirReady = false;
  #snapshotReady = false;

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
    this.#load();
  }

  #load() {
    if (!this.filePath) return;
    this.#loadSnapshot();
    this.#loadJournal();
    this.#prune();
  }

  #loadSnapshot() {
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
    this.#snapshotReady = true;
    this.#dirReady = true;
  }

  #loadJournal() {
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
    this.#journalEntries = lines.length;
    this.#dirReady = true;
  }

  #prune() {
    const now = this.now();
    for (const [key, entry] of this.entries) {
      if (!(entry.expires_at_ms > now)) this.entries.delete(key);
    }
    const excess = this.entries.size - this.maxEntries;
    if (excess === 1) {
      let oldestKey = null;
      let oldestCreated = Infinity;
      for (const [key, entry] of this.entries) {
        if (entry.created_at_ms < oldestCreated) {
          oldestCreated = entry.created_at_ms;
          oldestKey = key;
        }
      }
      if (oldestKey !== null) this.entries.delete(oldestKey);
    } else if (excess > 1) {
      const ordered = [...this.entries.entries()].sort((a, b) => a[1].created_at_ms - b[1].created_at_ms);
      for (const [key] of ordered.slice(0, excess)) this.entries.delete(key);
    }
  }

  #ensureDir() {
    if (this.#dirReady) return;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    this.#dirReady = true;
  }

  #writeSnapshot(entries) {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    this.#dirReady = true;
    const payload = `${JSON.stringify({ schema: SCHEMA, entries })}\n`;
    const tmp = `${this.filePath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    fs.writeFileSync(tmp, payload, { mode: 0o600 });
    fs.renameSync(tmp, this.filePath);
    this.#snapshotReady = true;
  }

  #ensureBaseSnapshot() {
    if (this.#snapshotReady) return;
    if (fs.existsSync(this.filePath)) {
      this.#snapshotReady = true;
      return;
    }
    this.#writeSnapshot([]);
  }

  #appendJournal(entry) {
    this.#ensureDir();
    this.#ensureBaseSnapshot();
    const line = `${JSON.stringify(toPersistedRecord(entry, true))}\n`;
    fs.appendFileSync(this.journalPath, line, { mode: 0o600 });
    this.#journalEntries += 1;
    if (this.#journalEntries >= this.compactThreshold) {
      this.#compact();
    }
  }

  #compact() {
    const entries = [...this.entries.values()].map((entry) => toPersistedRecord(entry, false));
    this.#writeSnapshot(entries);
    if (this.journalPath) {
      fs.rmSync(this.journalPath, { force: true });
    }
    this.#journalEntries = 0;
  }

  compact() {
    this.#prune();
    if (!this.filePath) return;
    if (this.#journalEntries === 0 && !fs.existsSync(this.journalPath)) return;
    this.#compact();
  }

  get(identityKey, fingerprint) {
    this.#prune();
    const entry = this.entries.get(keyDigest(identityKey));
    if (!entry) return null;
    if (entry.fingerprint !== fingerprint) throw new IdempotencyConflictError();
    return { result: clone(entry.result), persisted_redacted: entry.persisted_redacted === true };
  }

  put(identityKey, fingerprint, result) {
    // Prune before the conflict check so an expired entry can never trigger a
    // false IdempotencyConflictError for a legitimately reused identity.
    this.#prune();
    const digest = keyDigest(identityKey);
    const existing = this.entries.get(digest);
    if (existing && existing.fingerprint !== fingerprint) throw new IdempotencyConflictError();
    const now = this.now();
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
    this.#prune();
    if (this.filePath) {
      this.#appendJournal(entry);
    }
    return clone(result);
  }

  size() {
    this.#prune();
    return this.entries.size;
  }
}

export const IDEMPOTENCY_DEFAULT_TTL_MS = DEFAULT_TTL_MS;
export const IDEMPOTENCY_DEFAULT_MAX_ENTRIES = DEFAULT_MAX_ENTRIES;
