PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS events (
  seq INTEGER PRIMARY KEY,
  ts TEXT NOT NULL,
  type TEXT NOT NULL,
  action TEXT,
  status TEXT,
  audit_id TEXT NOT NULL UNIQUE,
  device_id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  job_id TEXT NOT NULL,
  principal TEXT,
  snapshot_id TEXT,
  redacted_summary TEXT NOT NULL,
  canonical_json TEXT NOT NULL,
  previous_hash TEXT NOT NULL,
  event_hash TEXT NOT NULL UNIQUE,
  CHECK (length(previous_hash) = 64),
  CHECK (length(event_hash) = 64)
) STRICT;

CREATE INDEX IF NOT EXISTS events_type_device_idx ON events(type, device_id);
CREATE INDEX IF NOT EXISTS events_type_principal_idx ON events(type, principal);
CREATE INDEX IF NOT EXISTS events_execution_adapter_idx
  ON events(json_extract(canonical_json, '$.adapter')) WHERE type = 'execution';
CREATE INDEX IF NOT EXISTS events_execution_repo_idx
  ON events(json_extract(canonical_json, '$.repo')) WHERE type = 'execution';

CREATE TABLE IF NOT EXISTS blobs (
  id TEXT PRIMARY KEY,
  sha256 TEXT NOT NULL,
  bytes INTEGER NOT NULL,
  content BLOB NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS checkpoints (
  seq INTEGER PRIMARY KEY,
  event_seq INTEGER NOT NULL,
  event_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (event_seq) REFERENCES events(seq)
) STRICT;

CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;

INSERT OR IGNORE INTO meta(key, value) VALUES ('schema_version', '1');
INSERT OR IGNORE INTO meta(key, value) VALUES ('protocol', 'chefgroep.commander.protocol.v1');
INSERT OR IGNORE INTO meta(key, value) VALUES (
  'append_semantics',
  'SQLite is not append-only. Application triggers plus previous_hash+canonical_event hash chaining make mutation detectable.'
);

CREATE VIRTUAL TABLE IF NOT EXISTS events_fts USING fts5(
  audit_id,
  type,
  action,
  status,
  redacted_summary,
  device_id,
  session_id,
  job_id,
  content='events',
  content_rowid='seq'
);

CREATE TRIGGER IF NOT EXISTS events_ai AFTER INSERT ON events BEGIN
  INSERT INTO events_fts(
    rowid, audit_id, type, action, status, redacted_summary, device_id, session_id, job_id
  ) VALUES (
    new.seq, new.audit_id, new.type, new.action, new.status, new.redacted_summary,
    new.device_id, new.session_id, new.job_id
  );
END;

CREATE TRIGGER IF NOT EXISTS events_no_update BEFORE UPDATE ON events BEGIN
  SELECT RAISE(ABORT, 'audit events are append-only at application level');
END;

CREATE TRIGGER IF NOT EXISTS events_no_delete BEFORE DELETE ON events BEGIN
  SELECT RAISE(ABORT, 'audit events are append-only at application level');
END;

CREATE TRIGGER IF NOT EXISTS blobs_no_update BEFORE UPDATE ON blobs BEGIN
  SELECT RAISE(ABORT, 'audit blobs are write-once');
END;

CREATE TRIGGER IF NOT EXISTS blobs_no_delete BEFORE DELETE ON blobs BEGIN
  SELECT RAISE(ABORT, 'audit blobs are write-once');
END;

CREATE TRIGGER IF NOT EXISTS checkpoints_no_update BEFORE UPDATE ON checkpoints BEGIN
  SELECT RAISE(ABORT, 'checkpoints are append-only at application level');
END;

CREATE TRIGGER IF NOT EXISTS checkpoints_no_delete BEFORE DELETE ON checkpoints BEGIN
  SELECT RAISE(ABORT, 'checkpoints are append-only at application level');
END;
