import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const SCHEMA = 'commander.leases.v1';
const DEFAULT_TTL_MS = 60_000;
const MAX_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_MAX_ENTRIES = 4096;
const ID_RE = /^[A-Za-z][A-Za-z0-9._:/-]{0,255}$/;

export class LeaseError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'LeaseError';
    this.code = code;
  }
}

function validateId(name, value) {
  if (typeof value !== 'string' || !ID_RE.test(value)) {
    throw new LeaseError(`${name} is invalid`, 'LEASE_INVALID');
  }
  return value;
}

function validateTtl(ttlMs) {
  if (!Number.isInteger(ttlMs) || ttlMs <= 0 || ttlMs > MAX_TTL_MS) {
    throw new LeaseError(`ttl_ms must be between 1 and ${MAX_TTL_MS}`, 'LEASE_INVALID');
  }
  return ttlMs;
}

function clone(value) {
  return value == null ? value : structuredClone(value);
}

function validateLeaseRecord(lease) {
  if (!lease || typeof lease !== 'object') {
    throw new LeaseError('lease registry entry is invalid', 'LEASE_STATE_INVALID');
  }
  try {
    validateId('lease_id', lease.lease_id);
    validateId('resource_id', lease.resource_id);
    validateId('owner_id', lease.owner_id);
  } catch {
    throw new LeaseError('lease registry entry is invalid', 'LEASE_STATE_INVALID');
  }
  if (
    !Number.isInteger(lease.acquired_at_ms) ||
    !Number.isInteger(lease.expires_at_ms) ||
    !Number.isInteger(lease.revision)
  ) {
    throw new LeaseError('lease registry entry timing is invalid', 'LEASE_STATE_INVALID');
  }
}

export class LeaseRegistry {
  constructor({
    filePath = null,
    defaultTtlMs = DEFAULT_TTL_MS,
    maxEntries = DEFAULT_MAX_ENTRIES,
    compactThreshold = maxEntries,
    now = Date.now,
  } = {}) {
    validateTtl(defaultTtlMs);
    if (!Number.isInteger(maxEntries) || maxEntries <= 0) {
      throw new LeaseError('maxEntries must be positive', 'LEASE_INVALID');
    }
    if (!Number.isInteger(compactThreshold) || compactThreshold <= 0) {
      throw new LeaseError('compactThreshold must be positive', 'LEASE_INVALID');
    }
    this.filePath = filePath;
    this.journalPath = filePath ? `${filePath}.wal` : null;
    this.defaultTtlMs = defaultTtlMs;
    this.maxEntries = maxEntries;
    this.compactThreshold = compactThreshold;
    this.now = now;
    this.entries = new Map();
    this._journalEntries = 0;
    this._dirReady = false;
    this._snapshotReady = false;
    this._load();
  }

  _load() {
    if (!this.filePath) return;
    this._loadSnapshot();
    this._loadJournal();
    this.reap({ persist: false });
  }

  _loadSnapshot() {
    if (!fs.existsSync(this.filePath)) return;
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
    } catch {
      throw new LeaseError('lease registry is malformed', 'LEASE_STATE_INVALID');
    }
    if (parsed?.schema !== SCHEMA || !Array.isArray(parsed.leases)) {
      throw new LeaseError('lease registry schema is invalid', 'LEASE_STATE_INVALID');
    }
    for (const lease of parsed.leases) {
      validateLeaseRecord(lease);
      this.entries.set(lease.resource_id, clone(lease));
    }
    this._snapshotReady = true;
    this._dirReady = true;
  }

  _loadJournal() {
    if (!this.journalPath || !fs.existsSync(this.journalPath)) return;
    const raw = fs.readFileSync(this.journalPath, 'utf8');
    if (raw.length === 0) return;
    if (!raw.endsWith('\n')) {
      throw new LeaseError('lease journal is truncated', 'LEASE_STATE_INVALID');
    }
    const lines = raw.slice(0, -1).split('\n');
    for (const line of lines) {
      if (line.length === 0) {
        throw new LeaseError('lease journal is malformed', 'LEASE_STATE_INVALID');
      }
      let record;
      try {
        record = JSON.parse(line);
      } catch {
        throw new LeaseError('lease journal is malformed', 'LEASE_STATE_INVALID');
      }
      if (!record || typeof record !== 'object' || record.schema !== SCHEMA) {
        throw new LeaseError('lease journal schema is invalid', 'LEASE_STATE_INVALID');
      }
      if (record.op === 'upsert') {
        validateLeaseRecord(record.lease);
        this.entries.set(record.lease.resource_id, clone(record.lease));
      } else if (record.op === 'delete') {
        try {
          validateId('resource_id', record.resource_id);
        } catch {
          throw new LeaseError('lease journal delete entry is invalid', 'LEASE_STATE_INVALID');
        }
        this.entries.delete(record.resource_id);
      } else {
        throw new LeaseError('lease journal operation is invalid', 'LEASE_STATE_INVALID');
      }
    }
    this._journalEntries = lines.length;
    this._dirReady = true;
  }

  _ensureDir() {
    if (this._dirReady) return;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true, mode: 0o700 });
    this._dirReady = true;
  }

  _writeSnapshot(leases) {
    this._ensureDir();
    const payload = `${JSON.stringify({ schema: SCHEMA, leases })}\n`;
    const tmp = `${this.filePath}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
    fs.writeFileSync(tmp, payload, { mode: 0o600 });
    fs.renameSync(tmp, this.filePath);
    this._snapshotReady = true;
  }

  _ensureBaseSnapshot() {
    if (this._snapshotReady) return;
    if (fs.existsSync(this.filePath)) {
      this._snapshotReady = true;
      return;
    }
    this._writeSnapshot([]);
  }

  _appendJournal(record) {
    if (!this.filePath) return;
    this._ensureDir();
    this._ensureBaseSnapshot();
    const line = `${JSON.stringify(record)}\n`;
    fs.appendFileSync(this.journalPath, line, { mode: 0o600 });
    this._journalEntries += 1;
    if (this._journalEntries >= this.compactThreshold) {
      this._compact();
    }
  }

  _compact() {
    this.reap({ persist: false });
    this._writeSnapshot([...this.entries.values()]);
    if (this.journalPath) {
      fs.rmSync(this.journalPath, { force: true });
    }
    this._journalEntries = 0;
  }

  compact() {
    this.reap({ persist: false });
    if (!this.filePath) return;
    if (this._journalEntries === 0 && !fs.existsSync(this.journalPath)) return;
    this._compact();
  }

  _getActiveLease(resource_id, now = this.now()) {
    const lease = this.entries.get(resource_id);
    if (!lease) return null;
    if (lease.expires_at_ms <= now) {
      this.entries.delete(resource_id);
      return null;
    }
    return lease;
  }

  reap({ persist = false } = {}) {
    const now = this.now();
    const expired = [];
    for (const [resourceId, lease] of this.entries) {
      if (lease.expires_at_ms > now) continue;
      expired.push(clone(lease));
      this.entries.delete(resourceId);
    }
    if (persist && expired.length && this.filePath) this._compact();
    return expired;
  }

  acquire({ resource_id, owner_id, ttl_ms = this.defaultTtlMs } = {}) {
    validateId('resource_id', resource_id);
    validateId('owner_id', owner_id);
    validateTtl(ttl_ms);
    const now = this.now();
    const existing = this._getActiveLease(resource_id, now);
    if (existing) {
      if (existing.owner_id === owner_id) {
        // Re-acquire is the owner's keep-alive: extend the expiry, but never
        // shorten a longer lease granted by an earlier claim.
        existing.expires_at_ms = Math.max(existing.expires_at_ms, now + ttl_ms);
        this._appendJournal({ schema: SCHEMA, op: 'upsert', lease: existing });
        return clone(existing);
      }
      throw new LeaseError(`resource ${resource_id} is leased by another owner`, 'LEASE_CONFLICT');
    }
    if (this.entries.size >= this.maxEntries) {
      this.reap({ persist: false });
      if (this.entries.size >= this.maxEntries) {
        throw new LeaseError('lease registry capacity exceeded', 'LEASE_CAPACITY');
      }
    }
    const lease = {
      lease_id: `lease_${crypto.randomBytes(16).toString('hex')}`,
      resource_id,
      owner_id,
      acquired_at_ms: now,
      expires_at_ms: now + ttl_ms,
      revision: 1,
    };
    this.entries.set(resource_id, lease);
    this._appendJournal({ schema: SCHEMA, op: 'upsert', lease });
    return clone(lease);
  }

  renew({ resource_id, lease_id, owner_id, ttl_ms = this.defaultTtlMs } = {}) {
    validateId('resource_id', resource_id);
    validateId('lease_id', lease_id);
    validateId('owner_id', owner_id);
    validateTtl(ttl_ms);
    const now = this.now();
    const lease = this._getActiveLease(resource_id, now);
    if (!lease) throw new LeaseError(`no active lease for ${resource_id}`, 'LEASE_EXPIRED');
    if (lease.lease_id !== lease_id) throw new LeaseError('lease identity mismatch', 'LEASE_MISMATCH');
    if (lease.owner_id !== owner_id) throw new LeaseError('lease owner mismatch', 'LEASE_OWNER_MISMATCH');
    lease.expires_at_ms = now + ttl_ms;
    lease.revision += 1;
    this._appendJournal({ schema: SCHEMA, op: 'upsert', lease });
    return clone(lease);
  }

  assertOwned({ resource_id, lease_id, owner_id } = {}) {
    validateId('resource_id', resource_id);
    validateId('lease_id', lease_id);
    validateId('owner_id', owner_id);
    const lease = this._getActiveLease(resource_id);
    if (!lease) throw new LeaseError(`no active lease for ${resource_id}`, 'LEASE_EXPIRED');
    if (lease.lease_id !== lease_id) throw new LeaseError('lease identity mismatch', 'LEASE_MISMATCH');
    if (lease.owner_id !== owner_id) throw new LeaseError('lease owner mismatch', 'LEASE_OWNER_MISMATCH');
    return clone(lease);
  }

  release({ resource_id, lease_id, owner_id } = {}) {
    const lease = this.assertOwned({ resource_id, lease_id, owner_id });
    this.entries.delete(resource_id);
    this._appendJournal({ schema: SCHEMA, op: 'delete', resource_id });
    return lease;
  }

  get(resource_id) {
    validateId('resource_id', resource_id);
    return clone(this._getActiveLease(resource_id));
  }

  list() {
    this.reap({ persist: false });
    return [...this.entries.values()].map(clone).sort((a, b) => a.resource_id.localeCompare(b.resource_id));
  }
}

export const LEASE_DEFAULT_TTL_MS = DEFAULT_TTL_MS;
export const LEASE_MAX_TTL_MS = MAX_TTL_MS;
