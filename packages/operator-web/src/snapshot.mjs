export const SNAPSHOT_VERSION = 1;
export const SECTIONS = Object.freeze(['health', 'devices', 'sessions', 'jobs', 'audit']);
const MAX_ROWS = 200;
const MAX_BYTES = 1024 * 1024;

export class SnapshotError extends Error {}
export class UnauthorizedError extends SnapshotError {}

function record(value, keys) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new SnapshotError('Invalid record');
  if (Object.keys(value).some((key) => !keys.includes(key)))
    throw new SnapshotError('Unexpected field');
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
    return Object.fromEntries(
      Object.entries(fields).map(([key, validate]) => [key, validate(row[key])])
    );
  });
}

const optionalText = (value) => text(value, { nullable: true });

export function trustedAccountUrl(value, issuer) {
  if (typeof value !== 'string' || typeof issuer !== 'string') return null;
  try {
    const target = new URL(value);
    const identity = new URL(issuer);
    if (
      target.protocol !== 'https:' ||
      identity.protocol !== 'https:' ||
      target.origin !== identity.origin ||
      target.username ||
      target.password
    )
      return null;
    return target.href;
  } catch {
    return null;
  }
}

export function decodeAccount(value) {
  const data = record(value, [
    'subject',
    'issuer',
    'resource',
    'scopes',
    'expiresAt',
    'accountUrl',
    'connectionsUrl',
    'clientId',
  ]);
  const issuer = text(data.issuer, { max: 2048 });
  const resource = text(data.resource, { max: 2048 });
  for (const address of [issuer, resource]) {
    let url;
    try {
      url = new URL(address);
    } catch {
      throw new SnapshotError('Invalid account URL');
    }
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
      throw new SnapshotError('Invalid account URL');
  }
  if (!Array.isArray(data.scopes) || data.scopes.length > 128)
    throw new SnapshotError('Invalid scopes');
  const link = (value) => {
    if (value === null) return null;
    const result = trustedAccountUrl(text(value, { max: 2048 }), issuer);
    if (!result) throw new SnapshotError('Foreign account link');
    return result;
  };
  return {
    subject: text(data.subject),
    issuer,
    resource,
    scopes: data.scopes.map((scope) => text(scope, { max: 128 })),
    expiresAt: data.expiresAt === null ? null : timestamp(data.expiresAt),
    accountUrl: link(data.accountUrl),
    connectionsUrl: link(data.connectionsUrl),
    clientId: text(data.clientId, { max: 2048 }),
  };
}

export function decodeSnapshot(value) {
  const data = record(value, ['schema_version', 'observed_at', 'availability', ...SECTIONS]);
  if (data.schema_version !== SNAPSHOT_VERSION)
    throw new SnapshotError('Unsupported snapshot version');
  const availability = record(data.availability, SECTIONS);
  for (const name of SECTIONS) {
    if (!['ready', 'unavailable'].includes(availability[name]))
      throw new SnapshotError('Invalid section state');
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
      created: (item) => (item === null ? null : timestamp(item)),
      kind: optionalText,
      sub: optionalText,
    }),
    jobs: rows(data.jobs, {
      job_id: optionalText,
      session_id: optionalText,
      device_id: optionalText,
      state: optionalText,
    }),
    audit: rows(data.audit, {
      audit_id: optionalText,
      ts: (item) => (item === null ? null : timestamp(item)),
      type: optionalText,
      action: optionalText,
      status: optionalText,
      device_id: optionalText,
      session_id: optionalText,
      principal: optionalText,
      redacted_summary: (item) => text(item, { max: 4096 }),
    }),
  };
}

async function boundedJson(response, maximumBytes = MAX_BYTES) {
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
      if (size > maximumBytes) throw new SnapshotError('Response exceeds size limit');
      body += decoder.decode(chunk.value, { stream: true });
    }
    body += decoder.decode();
    return JSON.parse(body);
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export function createSnapshotController({
  fetch: fetchImpl,
  render,
  includeAccount = false,
  expectedSubject = null,
  sessionBinding = null,
}) {
  let request = null;
  let generation = 0;
  let disposed = false;
  let previous = null;
  let authorizationLost = false;

  async function refresh() {
    if (disposed) return;
    // A fresh login requires a new page and CSRF controls, even if another tab
    // subsequently changes this browser's cookie.
    if (authorizationLost) {
      render({ kind: 'unauthorized' });
      return;
    }
    const current = ++generation;
    request?.abort();
    request = new AbortController();
    const active = request;
    render({ kind: 'loading', previous });
    let deadlineReached = false;
    const timer = setTimeout(() => {
      deadlineReached = true;
      active.abort();
    }, 10_000);
    try {
      // Bind both reads to the page that supplied the logout form. A cookie
      // changed by another tab must not switch the identity behind this view.
      const headers = {
        Accept: 'application/json',
        ...(sessionBinding ? { 'X-Commander-Session': sessionBinding } : {}),
      };
      const response = await fetchImpl('/app/api/snapshot', {
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        signal: active.signal,
        headers,
      });
      if (response.status === 401 || response.status === 403)
        throw new UnauthorizedError('Login required');
      if (!response.ok) throw new SnapshotError('Snapshot unavailable');
      const snapshot = decodeSnapshot(await boundedJson(response));
      if (disposed || current !== generation) return;
      let account = null;
      if (includeAccount) {
        try {
          const session = await fetchImpl('/app/api/session', {
            credentials: 'same-origin',
            cache: 'no-store',
            redirect: 'error',
            signal: active.signal,
            headers,
          });
          if (session.status === 401 || session.status === 403)
            throw new UnauthorizedError('Login required');
          if (!session.ok) throw new SnapshotError('Session unavailable');
          account = decodeAccount(await boundedJson(session, 64 * 1024));
          if (expectedSubject !== null && account.subject !== expectedSubject)
            throw new UnauthorizedError('Identity changed; reload required');
        } catch (error) {
          if (error instanceof UnauthorizedError || (active.signal.aborted && !deadlineReached))
            throw error;
          // The authenticated snapshot remains useful when optional account
          // metadata fails or reaches this refresh's deadline. Replacement
          // and disposal still fence publication below; never mask revocation.
        }
      }
      if (disposed || current !== generation) return;
      previous = snapshot;
      render({
        kind: 'ready',
        snapshot,
        ...(includeAccount ? { account, accountUnavailable: !account } : {}),
      });
    } catch (error) {
      if (disposed || current !== generation) return;
      if (error instanceof UnauthorizedError) {
        previous = null;
        authorizationLost = true;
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
