export const SNAPSHOT_VERSION = 1;
export const SECTIONS = Object.freeze(['health', 'devices', 'sessions', 'jobs', 'audit']);
const MAX_ROWS = 200;
const MAX_BYTES = 1024 * 1024;

export class SnapshotError extends Error {}
export class UnauthorizedError extends SnapshotError {}

function record(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new SnapshotError('Invalid record');
  if (Object.keys(value).some((key) => !keys.includes(key))) throw new SnapshotError('Unexpected field');
  return value;
}

function text(value, { nullable = false, max = 512 } = {}) {
  if (nullable && value === null) return null;
  if (typeof value !== 'string' || value.length > max) throw new SnapshotError('Invalid text');
  return value;
}

function timestamp(value) {
  const result = text(value, { max: 40 });
  if (!/^\d{4}-\d\d-\d\dT/.test(result) || !Number.isFinite(Date.parse(result))) {
    throw new SnapshotError('Invalid observation time');
  }
  return result;
}

function rows(value, fields) {
  if (!Array.isArray(value) || value.length > MAX_ROWS) throw new SnapshotError('Invalid rows');
  return value.map((entry) => {
    const row = record(entry, Object.keys(fields));
    return Object.fromEntries(Object.entries(fields).map(([key, validate]) => [key, validate(row[key])]));
  });
}

const optionalText = (value) => text(value, { nullable: true });

export function decodeSnapshot(value) {
  const data = record(value, ['schema_version', 'observed_at', 'availability', ...SECTIONS]);
  if (data.schema_version !== SNAPSHOT_VERSION) throw new SnapshotError('Unsupported snapshot version');
  const availability = record(data.availability, SECTIONS);
  for (const name of SECTIONS) {
    if (!['ready', 'unavailable'].includes(availability[name])) throw new SnapshotError('Invalid section state');
  }
  const health = record(data.health, ['ok', 'status', 'service', 'device_id', 'auth_required']);
  if (typeof health.ok !== 'boolean' || typeof health.auth_required !== 'boolean') {
    throw new SnapshotError('Invalid health flags');
  }
  return {
    schema_version: SNAPSHOT_VERSION,
    observed_at: timestamp(data.observed_at),
    availability: { ...availability },
    health: {
      ok: health.ok,
      status: optionalText(health.status),
      service: text(health.service),
      device_id: text(health.device_id),
      auth_required: health.auth_required,
    },
    devices: rows(data.devices, { device_id: text, health: text, lifecycle: text, route: text }),
    sessions: rows(data.sessions, {
      session_id: text,
      created: (item) => item === null ? null : timestamp(item),
      kind: optionalText,
      sub: optionalText,
    }),
    jobs: rows(data.jobs, {
      job_id: optionalText, session_id: optionalText, device_id: optionalText, state: optionalText,
    }),
    audit: rows(data.audit, {
      audit_id: optionalText, ts: (item) => item === null ? null : timestamp(item), type: optionalText, action: optionalText,
      status: optionalText, device_id: optionalText, session_id: optionalText, principal: optionalText,
      redacted_summary: (item) => text(item, { max: 4096 }),
    }),
  };
}

async function boundedJson(response) {
  const reader = response.body?.getReader();
  if (!reader) throw new SnapshotError('Missing response body');
  const decoder = new TextDecoder();
  let size = 0;
  let body = '';
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > MAX_BYTES) throw new SnapshotError('Snapshot exceeds size limit');
      body += decoder.decode(chunk.value, { stream: true });
    }
    body += decoder.decode();
    return JSON.parse(body);
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export function createSnapshotController({ fetch: fetchImpl, render }) {
  let request = null;
  let generation = 0;
  let disposed = false;
  let previous = null;

  async function refresh() {
    if (disposed) return;
    const current = ++generation;
    request?.abort();
    request = new AbortController();
    const active = request;
    render({ kind: 'loading', previous });
    const timer = setTimeout(() => active.abort(), 10_000);
    try {
      const response = await fetchImpl('/app/api/snapshot', {
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        signal: active.signal,
        headers: { Accept: 'application/json' },
      });
      if (response.status === 401 || response.status === 403) throw new UnauthorizedError('Login required');
      if (!response.ok) throw new SnapshotError('Snapshot unavailable');
      const snapshot = decodeSnapshot(await boundedJson(response));
      if (disposed || current !== generation) return;
      previous = snapshot;
      render({ kind: 'ready', snapshot });
    } catch (error) {
      if (disposed || current !== generation) return;
      if (error instanceof UnauthorizedError) {
        previous = null;
        render({ kind: 'unauthorized' });
      } else {
        render({ kind: 'error', previous });
      }
    } finally {
      clearTimeout(timer);
      if (current === generation) request = null;
    }
  }

  return {
    refresh,
    dispose() {
      disposed = true;
      generation += 1;
      request?.abort();
      previous = null;
    },
  };
}
