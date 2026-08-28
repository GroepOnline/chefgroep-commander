import { AddressError, addressFromRecord, assertSegment, formatAddress, makeAddress } from './address.js';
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

export const SCREENSHOT_OMIT_REASONS = Object.freeze(['encoded_size_cap', 'caller_declined']);
export const SCREENSHOT_OMIT_REASON = Object.freeze({
  encoded_size_cap: 'encoded_size_cap',
  caller_declined: 'caller_declined',
});

export const SCREENSHOT_RESULT_REQUIRED = Object.freeze([
  'protocol',
  'schema_version',
  'device_id',
  'mime_type',
  'bytes',
  'sha256',
  'backend',
  'captured_at',
  'expires_at',
  'file_ref',
  'blob_ref',
  'image_included',
]);

const SHA256_RE = /^[0-9a-f]{64}$/;
const SCREENSHOT_ALLOWED_KEYS = new Set([...SCREENSHOT_RESULT_REQUIRED, 'image_omit_reason']);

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

function requireIsoTime(name, value) {
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
    throw new ProtocolError(`${name} must be an ISO-8601 timestamp`);
  }
  return value;
}

function decodeFileRef(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new ProtocolError('file_ref must be a local-path object');
  }
  if (raw.kind !== 'local-path' || typeof raw.path !== 'string' || raw.path.length === 0) {
    throw new ProtocolError('file_ref must be a local-path');
  }
  return {
    kind: 'local-path',
    path: raw.path,
    expires_at: requireIsoTime('file_ref.expires_at', raw.expires_at),
  };
}

function decodeBlobRef(raw) {
  if (!raw || typeof raw !== 'object') {
    throw new ProtocolError('blob_ref must be a sha256 object');
  }
  if (raw.kind !== 'sha256' || typeof raw.id !== 'string' || !SHA256_RE.test(raw.sha256)) {
    throw new ProtocolError('blob_ref must be sha256');
  }
  if (!Number.isInteger(raw.bytes) || raw.bytes < 0) {
    throw new ProtocolError('blob_ref.bytes must be a non-negative integer');
  }
  if (raw.id !== `sha256:${raw.sha256}`) {
    throw new ProtocolError('blob_ref.id must match sha256 digest');
  }
  return {
    kind: 'sha256',
    id: raw.id,
    sha256: raw.sha256,
    bytes: raw.bytes,
  };
}

function protocolDeviceId(value) {
  try {
    return assertSegment('device_id', value);
  } catch (err) {
    if (err instanceof AddressError) throw new ProtocolError(err.message);
    throw err;
  }
}

export function createScreenshotResult(input = {}) {
  const image_included = Boolean(input.image_included);
  const result = {
    protocol: PROTOCOL_ID,
    schema_version: SCHEMA_VERSION,
    device_id: input.device_id,
    mime_type: input.mime_type,
    bytes: input.bytes,
    sha256: input.sha256,
    backend: input.backend,
    captured_at: input.captured_at,
    expires_at: input.expires_at,
    file_ref: input.file_ref,
    blob_ref: input.blob_ref,
    image_included,
  };
  if (!image_included && input.image_omit_reason != null) {
    result.image_omit_reason = input.image_omit_reason;
  }
  return decodeScreenshotResult(result);
}

export function decodeScreenshotResult(raw) {
  const value = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!value || typeof value !== 'object') {
    throw new ProtocolError('ScreenshotResult must be an object');
  }
  if (value.protocol !== PROTOCOL_ID) {
    throw new ProtocolError(`unsupported protocol ${JSON.stringify(value.protocol)}`);
  }
  if (value.schema_version !== SCHEMA_VERSION) {
    throw new ProtocolError(`unsupported schema_version ${JSON.stringify(value.schema_version)}`);
  }
  for (const key of SCREENSHOT_RESULT_REQUIRED) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) {
      throw new ProtocolError(`ScreenshotResult missing ${key}`);
    }
  }
  for (const key of Object.keys(value)) {
    if (!SCREENSHOT_ALLOWED_KEYS.has(key)) {
      throw new ProtocolError(`ScreenshotResult unexpected ${key}`);
    }
  }
  if (value.mime_type !== 'image/png') {
    throw new ProtocolError('mime_type must be image/png');
  }
  if (!Number.isInteger(value.bytes) || value.bytes < 0) {
    throw new ProtocolError('bytes must be a non-negative integer');
  }
  if (!SHA256_RE.test(value.sha256)) {
    throw new ProtocolError('sha256 must be a 64-char hex digest');
  }
  if (typeof value.backend !== 'string' || value.backend.length === 0) {
    throw new ProtocolError('backend is required');
  }
  if (typeof value.image_included !== 'boolean') {
    throw new ProtocolError('image_included must be a boolean');
  }
  requireIsoTime('captured_at', value.captured_at);
  requireIsoTime('expires_at', value.expires_at);
  const file_ref = decodeFileRef(value.file_ref);
  const blob_ref = decodeBlobRef(value.blob_ref);
  if (blob_ref.sha256 !== value.sha256 || blob_ref.bytes !== value.bytes) {
    throw new ProtocolError('blob_ref must match sha256 and bytes');
  }
  const device_id = protocolDeviceId(value.device_id);
  const decoded = {
    protocol: PROTOCOL_ID,
    schema_version: SCHEMA_VERSION,
    device_id,
    mime_type: value.mime_type,
    bytes: value.bytes,
    sha256: value.sha256,
    backend: value.backend,
    captured_at: value.captured_at,
    expires_at: value.expires_at,
    file_ref,
    blob_ref,
    image_included: value.image_included,
  };
  if (value.image_included) {
    if (value.image_omit_reason != null) {
      throw new ProtocolError('image_omit_reason is only valid when the image is omitted');
    }
    return decoded;
  }
  if (value.image_omit_reason != null) {
    if (!SCREENSHOT_OMIT_REASONS.includes(value.image_omit_reason)) {
      throw new ProtocolError(`invalid image_omit_reason ${JSON.stringify(value.image_omit_reason)}`);
    }
    decoded.image_omit_reason = value.image_omit_reason;
  }
  return decoded;
}

export { RUN_RESULT_REQUIRED };
