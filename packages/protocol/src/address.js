/**
 * Canonical Commander address: device_id / session_id / job_id
 *
 * PID is never a route key. Purely numeric segments are rejected so a PID
 * cannot be smuggled into cross-device routing. PID may exist only as a
 * local attribute on Job / RunResult.
 */

const SEGMENT_RE = /^[A-Za-z][A-Za-z0-9._-]{0,127}$/;
const NUMERIC_RE = /^\d+$/;

export class AddressError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AddressError';
  }
}

export function isPidOnlyRoute(value) {
  if (value == null) return false;
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) return true;
  const text = String(value).trim();
  if (NUMERIC_RE.test(text)) return true;
  if (/^pid[:/]/i.test(text)) return true;
  return false;
}

export function assertSegment(name, value) {
  if (typeof value !== 'string' || value.length === 0) {
    throw new AddressError(`${name} is required`);
  }
  if (value.includes('/')) {
    throw new AddressError(`${name} must not contain '/'`);
  }
  if (NUMERIC_RE.test(value) || isPidOnlyRoute(value)) {
    throw new AddressError(`${name} must not be PID-shaped; PID is a local attribute only`);
  }
  if (!SEGMENT_RE.test(value)) {
    throw new AddressError(
      `${name} must start with a letter and use only [A-Za-z0-9._-] (got ${JSON.stringify(value)})`,
    );
  }
  return value;
}

export function parseAddress(text) {
  if (isPidOnlyRoute(text)) {
    throw new AddressError('PID-only routing is forbidden; use device_id/session_id/job_id');
  }
  if (typeof text !== 'string' || text.trim().length === 0) {
    throw new AddressError('address is required');
  }
  const parts = text.split('/');
  if (parts.length !== 3) {
    throw new AddressError('address must be device_id/session_id/job_id');
  }
  const [device_id, session_id, job_id] = parts;
  return makeAddress({ device_id, session_id, job_id });
}

export function makeAddress({ device_id, session_id, job_id }) {
  return {
    device_id: assertSegment('device_id', device_id),
    session_id: assertSegment('session_id', session_id),
    job_id: assertSegment('job_id', job_id),
  };
}

export function formatAddress(address) {
  const a = makeAddress(address);
  return `${a.device_id}/${a.session_id}/${a.job_id}`;
}

export function addressFromRecord(record) {
  return makeAddress({
    device_id: record.device_id,
    session_id: record.session_id,
    job_id: record.job_id,
  });
}
