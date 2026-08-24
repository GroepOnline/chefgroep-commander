export class FileEngineError extends Error {
  constructor(message, code) {
    super(message);
    this.name = this.constructor.name;
    this.code = code;
  }
}

export class StaleHashError extends FileEngineError {
  constructor(path, expected, actual) {
    super(`stale writer: expected_hash mismatch for ${path}`, 'STALE_HASH');
    this.path = path;
    this.expected = expected;
    this.actual = actual;
  }
}

export class OccurrenceError extends FileEngineError {
  constructor(count, expected) {
    super(`occurrence count ${count} != ${expected}`, 'OCCURRENCE');
    this.count = count;
    this.expected = expected;
  }
}

export class AllowlistError extends FileEngineError {
  constructor(message) {
    super(message, 'ALLOWLIST');
  }
}

export class SnapshotPathError extends FileEngineError {
  constructor(message) {
    super(message, 'SNAPSHOT_PATH');
  }
}

export class SnapshotNotFoundError extends FileEngineError {
  constructor(snapshotId) {
    super(`unknown snapshot_id ${snapshotId}`, 'SNAPSHOT_NOT_FOUND');
    this.snapshot_id = snapshotId;
  }
}
