import { addressFromRecord, formatAddress, makeAddress } from './address.js';
import { canonicalize, sha256hex } from './canonical.js';

export const PROTOCOL_ID = 'chefgroep.commander.protocol.v1';
export const SCHEMA_VERSION = 1;
export const DEFAULT_WINDOW_BYTES = 8192;

export const RUN_STATUSES = Object.freeze([
  'exited',
  'signaled',
  'timeout',
  'running',
  'failed',
]);

const RUN_RESULT_REQUIRED = [
  'protocol',
  'schema_version',
  'status',
  'exit_code',
  'signal',
  'stdout',
  'stderr',
  'stdout_cursor',
  'stderr_cursor',
  'stdout_blob_ref',
  'stderr_blob_ref',
  'duration_ms',
  'cwd',
  'host',
  'device_id',
  'session_id',
  'job_id',
  'pid',
  'files_changed',
  'snapshot_id',
  'audit_id',
];

export class ProtocolError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ProtocolError';
  }
}

function sliceUtf8(buf, start, end) {
  let s = start;
  let e = end;
  while (s < e && (buf[s] & 0xc0) === 0x80) s += 1;
  while (e > s && (buf[e - 1] & 0xc0) === 0x80) e -= 1;
  return buf.subarray(s, e).toString('utf8');
}

/**
 * Bound a text window. Cursor is the absolute end offset in bytes of the
 * full stream. Overflow is referenced by a content-addressed blob ref rather
 * than copied again into the tool response.
 */
export function boundWindow(text, { maxBytes = DEFAULT_WINDOW_BYTES, prefer = 'tail' } = {}) {
  const source = text ?? '';
  const buf = Buffer.from(source, 'utf8');
  if (buf.length <= maxBytes) {
    return {
      window: source,
      cursor: buf.length,
      truncated: false,
      overflow_bytes: 0,
    };
  }
  const slice =
    prefer === 'head' ? sliceUtf8(buf, 0, maxBytes) : sliceUtf8(buf, buf.length - maxBytes, buf.length);
  return {
    window: slice,
    cursor: buf.length,
    truncated: true,
    overflow_bytes: buf.length - Buffer.byteLength(slice, 'utf8'),
  };
}

export function blobRefFor(text) {
  const buf = Buffer.from(text ?? '', 'utf8');
  const sha256 = sha256hex(buf);
  return {
    kind: 'sha256',
    id: `sha256:${sha256}`,
    sha256,
    bytes: buf.length,
  };
}

function windowAndRef(text, maxBytes) {
  const bounded = boundWindow(text, { maxBytes });
  return {
    window: bounded.window,
    cursor: bounded.cursor,
    blob_ref: bounded.truncated ? blobRefFor(text) : null,
  };
}

function normalizeFilesChanged(files) {
  if (files == null) return [];
  if (!Array.isArray(files)) throw new ProtocolError('files_changed must be an array');
  return files.map((file) => {
    if (!file || typeof file.path !== 'string' || typeof file.op !== 'string') {
      throw new ProtocolError('files_changed entries need path and op');
    }
    const out = { path: file.path, op: file.op };
    if (file.hash) out.hash = file.hash;
    return out;
  });
}

export function createDevice(input = {}) {
  const device = {
    protocol: PROTOCOL_ID,
    schema_version: SCHEMA_VERSION,
    device_id: input.device_id,
    hostname: input.hostname ?? 'unknown',
    os: input.os ?? null,
    arch: input.arch ?? null,
    created_at: input.created_at ?? new Date().toISOString(),
  };
  makeAddress({
    device_id: device.device_id,
    session_id: 'ses_placeholder',
    job_id: 'job_placeholder',
  });
  return device;
}

export function createSession(input = {}) {
  makeAddress({
    device_id: input.device_id,
    session_id: input.session_id,
    job_id: 'job_placeholder',
  });
  if (input.env_overlay && Object.keys(input.env_overlay).length > 0) {
    throw new ProtocolError('Session must not carry env values; use env_keys only');
  }
  return {
    protocol: PROTOCOL_ID,
    schema_version: SCHEMA_VERSION,
    device_id: input.device_id,
    session_id: input.session_id,
    cwd: input.cwd ?? '',
    env_keys: Array.isArray(input.env_keys) ? [...input.env_keys] : [],
    owner: input.owner ?? null,
    created_at: input.created_at ?? new Date().toISOString(),
    ttl_s: input.ttl_s ?? null,
    status: input.status ?? 'open',
  };
}

export function createJob(input = {}) {
  const address = makeAddress({
    device_id: input.device_id,
    session_id: input.session_id,
    job_id: input.job_id,
  });
  const pid = input.pid === undefined || input.pid === null ? null : input.pid;
  if (pid != null && (!Number.isInteger(pid) || pid === 0)) {
    throw new ProtocolError('pid must be a non-zero integer or null');
  }
  return {
    protocol: PROTOCOL_ID,
    schema_version: SCHEMA_VERSION,
    ...address,
    pid,
    pgid: input.pgid ?? pid,
    state: input.state ?? 'created',
    timeout_ms: input.timeout_ms ?? null,
    created_at: input.created_at ?? new Date().toISOString(),
  };
}

export function createRunRequest(input = {}) {
  const device_id = input.device_id;
  const session_id = input.session_id;
  makeAddress({
    device_id,
    session_id,
    job_id: input.job_id ?? 'job_placeholder',
  });
  if (!input.command || typeof input.command !== 'string') {
    throw new ProtocolError('RunRequest.command is required');
  }
  return {
    protocol: PROTOCOL_ID,
    schema_version: SCHEMA_VERSION,
    device_id,
    session_id,
    job_id: input.job_id ?? null,
    command: input.command,
    cwd: input.cwd ?? null,
    timeout_ms: input.timeout_ms ?? null,
    wait: input.wait ?? 'exit',
    regex: input.regex ?? null,
  };
}

export function createRunResult(input = {}, { maxWindowBytes = DEFAULT_WINDOW_BYTES } = {}) {
  const address = makeAddress({
    device_id: input.device_id,
    session_id: input.session_id,
    job_id: input.job_id,
  });
  if (!RUN_STATUSES.includes(input.status)) {
    throw new ProtocolError(`invalid status ${JSON.stringify(input.status)}`);
  }
  const stdout = windowAndRef(input.stdout ?? '', maxWindowBytes);
  const stderr = windowAndRef(input.stderr ?? '', maxWindowBytes);
  const pid = input.pid === undefined || input.pid === null ? null : input.pid;
  if (pid != null && !Number.isInteger(pid)) {
    throw new ProtocolError('pid must be an integer or null');
  }
  const result = {
    protocol: PROTOCOL_ID,
    schema_version: SCHEMA_VERSION,
    status: input.status,
    exit_code: input.exit_code ?? null,
    signal: input.signal ?? null,
    stdout: stdout.window,
    stderr: stderr.window,
    stdout_cursor: stdout.cursor,
    stderr_cursor: stderr.cursor,
    stdout_blob_ref: stdout.blob_ref,
    stderr_blob_ref: stderr.blob_ref,
    duration_ms: input.duration_ms ?? 0,
    cwd: input.cwd ?? '',
    host: input.host ?? '',
    ...address,
    pid,
    files_changed: normalizeFilesChanged(input.files_changed),
    snapshot_id: input.snapshot_id ?? null,
    audit_id: input.audit_id ?? null,
  };
  return decodeRunResult(result);
}

export function encodeRunResult(result) {
  const decoded = decodeRunResult(result);
  return canonicalize(decoded);
}

export function decodeRunResult(raw) {
  const value = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!value || typeof value !== 'object') {
    throw new ProtocolError('RunResult must be an object');
  }
  if (value.protocol !== PROTOCOL_ID) {
    throw new ProtocolError(`unsupported protocol ${JSON.stringify(value.protocol)}`);
  }
  if (value.schema_version !== SCHEMA_VERSION) {
    throw new ProtocolError(`unsupported schema_version ${JSON.stringify(value.schema_version)}`);
  }
  for (const key of RUN_RESULT_REQUIRED) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) {
      throw new ProtocolError(`RunResult missing ${key}`);
    }
  }
  makeAddress(value);
  if (!RUN_STATUSES.includes(value.status)) {
    throw new ProtocolError(`invalid status ${JSON.stringify(value.status)}`);
  }
  if (typeof value.stdout !== 'string' || typeof value.stderr !== 'string') {
    throw new ProtocolError('stdout/stderr must be strings (bounded windows)');
  }
  if (!Number.isInteger(value.stdout_cursor) || !Number.isInteger(value.stderr_cursor)) {
    throw new ProtocolError('cursors must be integers');
  }
  if (value.pid != null && !Number.isInteger(value.pid)) {
    throw new ProtocolError('pid must be an integer or null');
  }
  return value;
}

export function resultAddress(result) {
  return formatAddress(addressFromRecord(result));
}

export { RUN_RESULT_REQUIRED };
