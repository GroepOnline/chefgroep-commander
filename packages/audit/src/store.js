import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import {
  GENESIS_HASH,
  canonicalize,
  chainHash,
  makeAddress,
  sha256hex,
} from '../../protocol/src/index.js';
import { assertNoForbiddenKeys, redact } from './redact.js';

const SCHEMA_SQL = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), 'schema.sql'),
  'utf8'
);

// A fully initialized audit database must reopen read-only while another
// process holds its append transaction. Replaying CREATE/INSERT on every
// connection takes a writer lock and can time out on shared CI hosts.
const REQUIRED_SCHEMA_OBJECTS = Object.freeze([
  'events', 'blobs', 'checkpoints', 'meta', 'events_fts',
  'events_type_device_idx', 'events_type_principal_idx',
  'events_execution_adapter_idx', 'events_execution_repo_idx',
  'events_ai', 'events_no_update', 'events_no_delete',
  'blobs_no_update', 'blobs_no_delete',
  'checkpoints_no_update', 'checkpoints_no_delete',
]);

function schemaReady(db) {
  const names = new Set(
    db.prepare('SELECT name FROM sqlite_schema').all().map(({ name }) => name)
  );
  if (!REQUIRED_SCHEMA_OBJECTS.every((name) => names.has(name))) return false;
  return db.prepare("SELECT value FROM meta WHERE key = 'schema_version'").get()?.value === '1';
}

function initializeSchema(db) {
  if (schemaReady(db)) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    // Another process may have initialized the schema while this connection
    // waited for the writer lock. Recheck after acquiring it.
    if (!schemaReady(db)) db.exec(SCHEMA_SQL);
    db.exec('COMMIT');
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* transaction may already be closed */ }
    throw error;
  }
}

const SYNCHRONOUS_PRAGMAS = Object.freeze({
  NORMAL: 'PRAGMA synchronous = NORMAL',
  FULL: 'PRAGMA synchronous = FULL',
});

const INSERT_EVENT_SQL = `INSERT INTO events (
  seq, ts, type, action, status, audit_id,
  device_id, session_id, job_id, principal, snapshot_id,
  redacted_summary, canonical_json, previous_hash, event_hash
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

const HEAD_EVENT_SQL = 'SELECT * FROM events ORDER BY seq DESC LIMIT 1';

/**
 * Resolve SQLite synchronous durability mode for AuditStore.
 * Defaults to NORMAL; supports FULL via constructor option or COMMANDER_AUDIT_SYNCHRONOUS.
 * Fails closed with AuditConfigError on any other value.
 */
export function resolveAuditSynchronous({ synchronous, env = process.env } = {}) {
  let raw;
  if (synchronous !== undefined) {
    raw = synchronous;
  } else {
    const envValue = env?.COMMANDER_AUDIT_SYNCHRONOUS;
    if (envValue === undefined || envValue === '') return 'NORMAL';
    raw = envValue;
  }
  if (typeof raw !== 'string') {
    throw new AuditConfigError(
      'audit synchronous mode must be NORMAL or FULL'
    );
  }
  const normalized = raw.trim().toUpperCase();
  if (!Object.hasOwn(SYNCHRONOUS_PRAGMAS, normalized)) {
    throw new AuditConfigError(
      `invalid audit synchronous mode ${JSON.stringify(raw)}; expected NORMAL or FULL`
    );
  }
  return normalized;
}

function configureAuditPragmas(db, { isMemory, synchronous }) {
  db.exec('PRAGMA busy_timeout = 15000');
  db.exec('PRAGMA foreign_keys = ON');
  if (isMemory) return;
  // Check current journal mode first so reopening an already-initialized WAL
  // database does not acquire a writer lock while another connection writes.
  const current = db.prepare('PRAGMA journal_mode').get();
  if (String(current?.journal_mode ?? '').toLowerCase() !== 'wal') {
    db.exec('PRAGMA journal_mode = WAL');
  }
  db.exec(SYNCHRONOUS_PRAGMAS[synchronous]);
}

const BANNED_HOME_DIRS = ['.claude-server-commander', '.desktop-commander-device'];

export class TamperError extends Error {
  constructor(message) {
    super(message);
    this.name = 'TamperError';
  }
}

export class AuditPathError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AuditPathError';
  }
}

export class AuditConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AuditConfigError';
  }
}

export class AuditWriteError extends Error {
  constructor(message, { cause } = {}) {
    super(message, { cause });
    this.name = 'AuditWriteError';
  }
}

/**
 * Durable audit path. persistDir defaults to `$persistDir/audit.sqlite`.
 * COMMANDER_AUDIT_PATH may override only a non-memory isolated filesystem path.
 * `:memory:` with persistDir configured is a config failure.
 */
export function resolveAuditDbPath({ persistDir = null, env = process.env } = {}) {
  const override = env?.COMMANDER_AUDIT_PATH;
  const hasOverride = override != null && String(override).length > 0;
  if (hasOverride) {
    if (override === ':memory:') {
      if (persistDir) {
        throw new AuditConfigError(
          'COMMANDER_AUDIT_PATH=:memory: is not allowed when persistDir is set'
        );
      }
      return ':memory:';
    }
    return assertIsolatedAuditPath(override);
  }
  if (!persistDir) return null;
  return path.join(path.resolve(persistDir), 'audit.sqlite');
}

function canonicalizeThroughExistingAncestor(targetPath) {
  const resolved = path.resolve(targetPath);
  let cursor = resolved;
  const suffix = [];
  while (true) {
    try {
      return path.join(fs.realpathSync.native(cursor), ...suffix);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      const parent = path.dirname(cursor);
      if (parent === cursor) throw error;
      suffix.unshift(path.basename(cursor));
      cursor = parent;
    }
  }
}

export function assertIsolatedAuditPath(dbPath) {
  if (!dbPath || dbPath === ':memory:') return dbPath;
  const resolved = canonicalizeThroughExistingAncestor(dbPath);
  const home = os.homedir();
  for (const name of BANNED_HOME_DIRS) {
    const banned = canonicalizeThroughExistingAncestor(path.join(home, name));
    if (resolved === banned || resolved.startsWith(banned + path.sep)) {
      throw new AuditPathError(
        `refusing to write audit DB under ${banned}; pass an isolated tmp path`
      );
    }
  }
  return resolved;
}

function row(stmt, ...params) {
  const got = stmt.get(...params);
  return got ?? null;
}

const EXECUTION_METADATA_KEYS = Object.freeze([
  'adapter',
  'correlation_id',
  'intent',
  'repo',
  'cwd',
  'duration_ms',
  'command_sha256',
  'capabilities',
]);

function boundedExecutionText(name, value, max) {
  if (value == null || value === '') return null;
  const text = redact(String(value));
  if (text.length > max) throw new Error(`execution ${name} must be <=${max} chars`);
  return text;
}

/**
 * Local SQLite audit log.
 *
 * SQLite itself is NOT append-only. This store:
 * - refuses UPDATE/DELETE via triggers;
 * - hash-chains events: sha256(previous_hash + "\\n" + canonical_event);
 * - indexes FTS5 over redacted metadata/summaries only.
 */
function validateAuditInput(input) {
  if (!input || typeof input !== 'object') throw new Error('audit event is required');
  assertNoForbiddenKeys(input);
  if (typeof input.type !== 'string' || input.type.length === 0 || input.type.length > 64) {
    throw new Error('audit event type is required and must be <=64 chars');
  }
  if (typeof (input.redacted_summary ?? '') !== 'string' || input.redacted_summary.length > 256) {
    throw new Error('audit redacted_summary must be <=256 chars');
  }
}

function executionFields(input) {
  const adapter = boundedExecutionText('adapter', input.adapter ?? 'unknown', 64);
  if (!adapter) throw new Error('execution adapter is required');
  const duration = input.duration_ms == null ? null : Number(input.duration_ms);
  if (duration != null && (!Number.isFinite(duration) || duration < 0)) {
    throw new Error('execution duration_ms must be a non-negative number');
  }
  const capabilities = Array.isArray(input.capabilities)
    ? input.capabilities.map((value) => redact(String(value)))
    : [];
  if (capabilities.length > 64 || capabilities.some((value) => value.length > 256)) {
    throw new Error('execution capabilities exceed bounds');
  }
  return {
    adapter,
    duration,
    capabilities,
    command: input.command == null ? null : String(input.command),
  };
}

export class AuditStore {
  /**
   * @param {{ path?: string, dir?: string, synchronous?: 'NORMAL' | 'FULL', env?: NodeJS.ProcessEnv }} [opts]
   *   `path` = sqlite file or ':memory:'. `dir` = isolated directory for `audit.sqlite`.
   *   `synchronous` = SQLite durability mode ('NORMAL' default, or 'FULL').
   */
  constructor({ path: dbPath, dir, synchronous, env = process.env } = {}) {
    const resolvedSynchronous = resolveAuditSynchronous({ synchronous, env });
    if (dir) dbPath = path.join(dir, 'audit.sqlite');
    if (!dbPath) dbPath = ':memory:';
    dbPath = assertIsolatedAuditPath(dbPath);
    if (dir) fs.mkdirSync(path.dirname(dbPath), { recursive: true, mode: 0o700 });
    this.path = dbPath;
    this.synchronous = resolvedSynchronous;
    this.db = new DatabaseSync(dbPath);
    try {
      configureAuditPragmas(this.db, {
        isMemory: dbPath === ':memory:',
        synchronous: resolvedSynchronous,
      });
      initializeSchema(this.db);
      this._stmtHead = this.db.prepare(HEAD_EVENT_SQL);
      this._stmtInsertEvent = this.db.prepare(INSERT_EVENT_SQL);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  head() {
    return row(this._stmtHead);
  }

  append(input) {
    validateAuditInput(input);
    const address = makeAddress({
      device_id: input.device_id,
      session_id: input.session_id,
      job_id: input.job_id,
    });
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const previous = this.head();
      const seq = previous ? Number(previous.seq) + 1 : 1;
      const previous_hash = previous ? previous.event_hash : GENESIS_HASH;
      const ts = input.ts ?? new Date().toISOString();
      const redacted_summary = redact(input.redacted_summary ?? input.type ?? 'event');
      const canonicalEvent = {
        schema_version: 1,
        seq,
        ts,
        type: input.type,
        action: input.action ?? null,
        status: input.status ?? null,
        ...address,
        principal: input.principal ?? null,
        snapshot_id: input.snapshot_id ?? null,
        redacted_summary,
        files_changed: input.files_changed ?? [],
        blob_refs: input.blob_refs ?? [],
      };
      for (const key of EXECUTION_METADATA_KEYS) {
        if (input[key] !== undefined && input[key] !== null) canonicalEvent[key] = input[key];
      }
      assertNoForbiddenKeys(canonicalEvent);
      const canonical_json = canonicalize(canonicalEvent);
      const event_hash = chainHash(previous_hash, canonical_json);
      const audit_id = `aud_${event_hash.slice(0, 32)}`;
      this._stmtInsertEvent.run(
        seq,
        ts,
        canonicalEvent.type,
        canonicalEvent.action,
        canonicalEvent.status,
        audit_id,
        address.device_id,
        address.session_id,
        address.job_id,
        canonicalEvent.principal,
        canonicalEvent.snapshot_id,
        redacted_summary,
        canonical_json,
        previous_hash,
        event_hash
      );
      this.db.exec('COMMIT');
      return { seq, audit_id, event_hash, previous_hash, ts };
    } catch (err) {
      try {
        this.db.exec('ROLLBACK');
      } catch {
        // already rolled back or not in a transaction
      }
      throw err;
    }
  }

  appendExecution(input) {
    if (!input || typeof input !== 'object') throw new Error('execution event is required');
    const { adapter, duration, capabilities, command } = executionFields(input);
    return this.append({
      type: 'execution',
      action: input.action ?? 'process.exec',
      status: input.status ?? null,
      device_id: input.device_id,
      session_id: input.session_id,
      job_id: input.job_id,
      principal: input.principal ?? null,
      redacted_summary:
        boundedExecutionText(
          'summary',
          input.redacted_summary ?? `${adapter} execution ${input.intent ?? ''}`.trim(),
          256
        ) ?? 'execution',
      adapter,
      correlation_id: boundedExecutionText('correlation_id', input.correlation_id, 128),
      intent: boundedExecutionText('intent', input.intent, 256),
      repo: boundedExecutionText('repo', input.repo, 256),
      cwd: boundedExecutionText('cwd', input.cwd, 1024),
      duration_ms: duration,
      command_sha256: command == null ? null : sha256hex(command),
      capabilities,
      files_changed: input.files_changed ?? [],
      blob_refs: input.blob_refs ?? [],
    });
  }

  _executionWhere({ adapter = null, device_id = null, principal = null, repo = null } = {}) {
    const clauses = ["type = 'execution'"];
    const params = [];
    for (const [field, value] of [
      ['adapter', adapter],
      ['device_id', device_id],
      ['principal', principal],
      ['repo', repo],
    ]) {
      if (value == null || value === '') continue;
      if (field === 'device_id' || field === 'principal') clauses.push(`${field} = ?`);
      else clauses.push(`json_extract(canonical_json, '$.${field}') = ?`);
      params.push(String(value));
    }
    return { where: clauses.join(' AND '), params };
  }

  listExecutions(filter = {}) {
    const { where, params } = this._executionWhere(filter);
    const rawLimit = filter.limit == null ? 1000 : Number(filter.limit);
    if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 10_000) {
      throw new Error('execution query limit must be an integer between 1 and 10000');
    }
    const rows = this.db
      .prepare(
        `SELECT audit_id, canonical_json FROM events WHERE ${where} ORDER BY seq DESC LIMIT ?`
      )
      .all(...params, rawLimit);
    return rows.map((item) => ({ audit_id: item.audit_id, ...JSON.parse(item.canonical_json) }));
  }

  countExecutions(filter = {}) {
    const { where, params } = this._executionWhere(filter);
    const got = this.db
      .prepare(`SELECT COUNT(*) AS count FROM events WHERE ${where}`)
      .get(...params);
    return Number(got?.count ?? 0);
  }

  putBlob(content) {
    const buf = Buffer.isBuffer(content) ? content : Buffer.from(content ?? '', 'utf8');
    const sha256 = sha256hex(buf);
    const id = `sha256:${sha256}`;
    const existing = row(this.db.prepare('SELECT id, bytes FROM blobs WHERE id = ?'), id);
    if (!existing) {
      this.db
        .prepare('INSERT INTO blobs (id, sha256, bytes, content) VALUES (?, ?, ?, ?)')
        .run(id, sha256, buf.length, buf);
    }
    return { id, sha256, bytes: buf.length };
  }

  getBlob(id) {
    const got = row(
      this.db.prepare('SELECT id, sha256, bytes, content FROM blobs WHERE id = ?'),
      id
    );
    if (!got) return null;
    return {
      id: got.id,
      sha256: got.sha256,
      bytes: Number(got.bytes),
      content: Buffer.from(got.content),
    };
  }

  /**
   * Recompute the chain. Detects bit-flips of canonical_json or event_hash.
   */
  verifyChain() {
    const rows = this.db.prepare('SELECT * FROM events ORDER BY seq ASC').all();
    let previous_hash = GENESIS_HASH;
    let expectedSeq = 1;
    for (const event of rows) {
      if (Number(event.seq) !== expectedSeq) {
        throw new TamperError(`gap at seq ${expectedSeq} (found ${event.seq})`);
      }
      if (event.previous_hash !== previous_hash) {
        throw new TamperError(`previous_hash mismatch at seq ${event.seq}`);
      }
      const recomputed = chainHash(event.previous_hash, event.canonical_json);
      if (recomputed !== event.event_hash) {
        throw new TamperError(`event_hash mismatch at seq ${event.seq}`);
      }
      let parsed;
      try {
        parsed = JSON.parse(event.canonical_json);
      } catch {
        throw new TamperError(`canonical_json is not JSON at seq ${event.seq}`);
      }
      if (canonicalize(parsed) !== event.canonical_json) {
        throw new TamperError(`canonical_json is not canonical at seq ${event.seq}`);
      }
      previous_hash = event.event_hash;
      expectedSeq += 1;
    }
    return {
      ok: true,
      count: rows.length,
      head_hash: rows.length ? rows[rows.length - 1].event_hash : GENESIS_HASH,
    };
  }

  checkpoint() {
    const verified = this.verifyChain();
    const head = this.head();
    if (!head) {
      throw new Error('cannot checkpoint an empty audit log');
    }
    const created_at = new Date().toISOString();
    const result = this.db
      .prepare('INSERT INTO checkpoints (event_seq, event_hash, created_at) VALUES (?, ?, ?)')
      .run(head.seq, head.event_hash, created_at);
    return {
      seq: Number(result.lastInsertRowid),
      event_seq: Number(head.seq),
      event_hash: head.event_hash,
      created_at,
      verified_count: verified.count,
    };
  }

  verifyCheckpoint(checkpointSeq) {
    const cp = row(this.db.prepare('SELECT * FROM checkpoints WHERE seq = ?'), checkpointSeq);
    if (!cp) throw new TamperError(`checkpoint ${checkpointSeq} not found`);
    const verified = this.verifyChain();
    const event = row(this.db.prepare('SELECT * FROM events WHERE seq = ?'), cp.event_seq);
    if (!event) throw new TamperError(`checkpoint ${checkpointSeq} points at missing event`);
    if (event.event_hash !== cp.event_hash) {
      throw new TamperError(`checkpoint ${checkpointSeq} event_hash does not match chain`);
    }
    return { ok: true, checkpoint: cp, head_hash: verified.head_hash };
  }

  listRecent(limit = 50) {
    const rawLimit = limit == null ? 50 : Number(limit);
    if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 500) {
      throw new Error('audit recent limit must be an integer between 1 and 500');
    }
    return this.db
      .prepare(
        `SELECT audit_id, ts, type, action, status, device_id, session_id, principal, redacted_summary
         FROM events ORDER BY seq DESC LIMIT ?`
      )
      .all(rawLimit);
  }

  searchFts(query) {
    const q = typeof query === 'string' ? query : '';
    if (q.length === 0) return [];
    if (q.length > 256) throw new Error('audit search query exceeds 256 chars');
    try {
      return this.db
        .prepare('SELECT audit_id, type, redacted_summary FROM events_fts WHERE events_fts MATCH ?')
        .all(q);
    } catch (err) {
      throw new Error(
        `audit FTS5 query rejected: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  /**
   * Test/repair helper: drop append-only triggers so a caller can mutate a row.
   * Production commanderd must not call this.
   */
  _dropAppendTriggersForTest() {
    this.db.exec('DROP TRIGGER IF EXISTS events_no_update');
    this.db.exec('DROP TRIGGER IF EXISTS events_no_delete');
  }

  close() {
    this.db.close();
  }
}

export function verifyAuditFile(dbPath) {
  // Fail closed on a missing path: opening would fabricate an empty DB
  // whose vacuously-valid chain would pass tamper-via-delete.
  if (!fs.existsSync(dbPath)) {
    return { ok: false, missing: true, count: 0 };
  }
  const store = new AuditStore({ path: dbPath });
  try {
    return store.verifyChain();
  } finally {
    store.close();
  }
}
