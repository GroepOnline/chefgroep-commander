import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { GatewayAuthenticationError, readBoundedOAuthJson, sameGatewayIdentity } from './oauth.mjs';
import { redact } from '../../audit/src/redact.js';
import { renderPage } from '../../operator-web/src/pages.mjs';

const OPERATOR_ROOT = new URL('../../operator-web/src/', import.meta.url);
const SESSION_MS = 12 * 60 * 60 * 1000;
const LOGIN_MS = 10 * 60 * 1000;
const SNAPSHOT_MAX_BYTES = 1024 * 1024 - 1;
const ASSET_CACHE = 'public, max-age=300';
const ASSETS = Object.freeze({
  '/ui/connect.css': ['operator.css', 'text/css; charset=utf-8'],
  '/ui/connect.js': ['app.mjs', 'text/javascript; charset=utf-8'],
  '/ui/snapshot.mjs': ['snapshot.mjs', 'text/javascript; charset=utf-8'],
  '/ui/components.mjs': ['components.mjs', 'text/javascript; charset=utf-8'],
});

function cookieValue(header, expectedName) {
  if (typeof header !== 'string' || !header) return null;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 1) continue;
    const name = part.slice(0, index).trim();
    if (name !== expectedName) continue;
    try {
      return decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      return null;
    }
  }
  return null;
}

function cookieName(secure) {
  return secure ? '__Host-commander-web' : 'commander-web';
}

function cookieHeader(name, value, { secure, maxAge, clear = false } = {}) {
  const parts = [`${name}=${clear ? '' : encodeURIComponent(value)}`, 'Path=/', 'HttpOnly', 'SameSite=Lax'];
  if (secure) parts.push('Secure');
  parts.push(`Max-Age=${clear ? 0 : maxAge ?? Math.floor(SESSION_MS / 1000)}`);
  return parts.join('; ');
}

function requestOrigin(req, fallbackHost, configuredPublicOrigin = null) {
  const host = typeof req.headers.host === 'string' ? req.headers.host.trim() : fallbackHost;
  // The trusted HTTPS origin is configured by the operator, not inferred from
  // the cloudflared -> loopback HTTP transport or untrusted forwarded headers.
  if (configuredPublicOrigin) {
    const configured = new URL(configuredPublicOrigin);
    try {
      // Compare authorities like-for-like: parsing under the configured scheme
      // drops its default port, so 'host:443' and 'host' are the same origin.
      // Authority-embedded components (userinfo, path, query, fragment) must
      // not be smuggled past the match: 'u@host' or 'host/path' stay foreign.
      const incoming = new URL(`${configured.protocol}//${host}`);
      if (
        !incoming.username &&
        !incoming.password &&
        (incoming.pathname === '/' || incoming.pathname === '') &&
        !incoming.search &&
        !incoming.hash &&
        incoming.host.toLowerCase() === configured.host.toLowerCase()
      ) {
        return configuredPublicOrigin;
      }
    } catch {
      // An unparseable Host header can never match the configured origin.
    }
  }
  const proto = req.socket?.encrypted ? 'https:' : 'http:';
  try {
    return new URL(`${proto}//${host}`).origin;
  } catch {
    return null;
  }
}

function csp(authOrigin) {
  const form = authOrigin ? `'self' ${authOrigin}` : "'self'";
  return [
    "default-src 'none'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
    "form-action " + form,
    "style-src 'self'",
    "script-src 'self'",
    "img-src 'self'",
    "font-src 'self'",
    "connect-src 'self'",
  ].join('; ');
}

function securityHeaders({ origin, contentType, cache = 'no-store', authOrigin }) {
  return {
    'Content-Type': contentType,
    'Cache-Control': cache,
    'Content-Security-Policy': csp(authOrigin),
    'X-Content-Type-Options': 'nosniff',
    // Preserve same-origin form Origin headers without leaking external referrers.
    'Referrer-Policy': 'same-origin',
    'X-Frame-Options': 'DENY',
    ...(origin ? { 'X-Commander-Origin': origin } : {}),
  };
}

function pkceVerifier() {
  return crypto.randomBytes(32).toString('base64url');
}

function pkceChallenge(verifier) {
  return crypto.createHash('sha256').update(verifier).digest('base64url');
}

function publicJob(job) {
  if (!job || typeof job !== 'object') return null;
  return {
    job_id: job.job_id ?? job.id ?? null,
    session_id: job.session_id ?? null,
    device_id: job.device_id ?? null,
    state: job.state ?? job.status ?? null,
  };
}

export function publicAuditEvent(event) {
  if (!event || typeof event !== 'object') return null;
  return {
    audit_id: event.audit_id ?? null,
    ts: event.ts ?? null,
    type: event.type ?? null,
    action: event.action ?? null,
    status: event.status ?? null,
    device_id: event.device_id ?? null,
    session_id: event.session_id ?? null,
    principal: event.principal ?? null,
    redacted_summary: redact(event.redacted_summary ?? ''),
  };
}

export function createOperatorWeb({
  oauth,
  authorizationServer,
  resource,
  fetchImpl = fetch,
  tokenEndpoint = null,
  now = Date.now,
  enabled = true,
  identityProviderLabel = 'de ingestelde identityprovider',
  appDomain = null,
} = {}) {
  let publicOrigin = null;
  if (appDomain != null && appDomain !== '') {
    let url;
    try {
      url = new URL(appDomain);
    } catch {
      throw new Error('Operator app domain must be an HTTPS origin without credentials or a path');
    }
    if (
      url.protocol !== 'https:' || url.username || url.password ||
      url.search || url.hash || url.pathname !== '/'
    ) {
      throw new Error('Operator app domain must be an HTTPS origin without credentials or a path');
    }
    publicOrigin = url.origin;
  }
  const sessions = new Map();
  const logins = new Map();
  const assets = new Map(Object.entries(ASSETS).map(([route, [file, type]]) => [
    route,
    { type, body: readFileSync(new URL(file, OPERATOR_ROOT), 'utf8') },
  ]));
  const loginEnabled = Boolean(oauth && authorizationServer && resource);
  const resolvedTokenEndpoint = tokenEndpoint || (loginEnabled ? new URL('/oauth/token', authorizationServer).href : null);
  if (resolvedTokenEndpoint) {
    const endpoint = new URL(resolvedTokenEndpoint);
    if (
      endpoint.protocol !== 'https:' ||
      endpoint.username ||
      endpoint.password ||
      endpoint.search ||
      endpoint.hash
    ) {
      throw new Error('Operator OAuth token endpoint must be HTTPS without credentials, query or fragment');
    }
  }

  function prune(map, field = 'expires') {
    const ts = now();
    for (const [id, item] of map) {
      if (item[field] <= ts) map.delete(id);
    }
  }

  function clientMetadata(origin) {
    return {
      client_id: `${origin}/oauth/client.json`,
      client_name: 'ChefGroep Commander',
      redirect_uris: [`${origin}/app/callback`],
      grant_types: ['authorization_code'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
      application_type: 'web',
    };
  }

  return {
    enabled,
    loginEnabled,
    async handle(req, res, url, ctx) {
      if (!enabled) return false;
      const origin = requestOrigin(req, ctx.host, publicOrigin);
      if (!origin) return false;
      const secure = origin.startsWith('https:');
      const mcpUrl = resource || `${origin}/mcp`;
      const authOrigin = authorizationServer ? new URL(authorizationServer).origin : null;
      const name = cookieName(secure);
      const sid = cookieValue(req.headers.cookie, name);
      prune(sessions);
      prune(logins);

      const send = (status, headers, body) => {
        res.writeHead(status, { ...securityHeaders({ origin, authOrigin, ...headers }), ...headers });
        res.end(body);
        return true;
      };

      if (req.method === 'GET' && assets.has(url.pathname)) {
        const asset = assets.get(url.pathname);
        return send(200, { 'Content-Type': asset.type, 'Cache-Control': ASSET_CACHE }, asset.body);
      }

      if (req.method === 'GET' && url.pathname === '/oauth/client.json') {
        return send(200, { 'Content-Type': 'application/json; charset=utf-8' }, JSON.stringify(clientMetadata(origin)));
      }

      if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/connect')) {
        const html = renderPage({
          page: url.pathname === '/' ? 'home' : 'connect',
          mcpUrl,
          origin,
          loginEnabled: this.loginEnabled,
          identityProviderLabel,
        });
        return send(200, { 'Content-Type': 'text/html; charset=utf-8' }, html);
      }

      const session = sid ? sessions.get(sid) : null;

      if (req.method === 'GET' && url.pathname === '/app/login') {
        if (!this.loginEnabled) {
          return send(503, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Operator login requires OAuth resource-server configuration');
        }
        const verifier = pkceVerifier();
        const state = crypto.randomBytes(24).toString('base64url');
        const csrf = crypto.randomBytes(24).toString('base64url');
        logins.set(state, { verifier, csrf, expires: now() + LOGIN_MS, origin });
        const authorize = new URL('/authorize', authorizationServer);
        authorize.searchParams.set('response_type', 'code');
        authorize.searchParams.set('client_id', clientMetadata(origin).client_id);
        authorize.searchParams.set('redirect_uri', `${origin}/app/callback`);
        authorize.searchParams.set('code_challenge', pkceChallenge(verifier));
        authorize.searchParams.set('code_challenge_method', 'S256');
        authorize.searchParams.set('resource', resource);
        authorize.searchParams.set('scope', 'commander:read');
        authorize.searchParams.set('state', state);
        res.writeHead(302, {
          Location: authorize.href,
          'Cache-Control': 'no-store',
          // Preserve same-origin form Origin headers without leaking external referrers.
          'Referrer-Policy': 'same-origin',
        });
        res.end();
        return true;
      }

      if (req.method === 'GET' && url.pathname === '/app/callback') {
        if (!this.loginEnabled) return send(503, { 'Content-Type': 'text/plain; charset=utf-8' }, 'login disabled');
        const state = url.searchParams.get('state');
        const code = url.searchParams.get('code');
        const pending = state ? logins.get(state) : null;
        logins.delete(state);
        if (!pending || pending.origin !== origin || !code) {
          return send(400, { 'Content-Type': 'text/plain; charset=utf-8' }, 'login failed');
        }
        let token;
        try {
          const body = new URLSearchParams({
            grant_type: 'authorization_code',
            code,
            redirect_uri: `${origin}/app/callback`,
            client_id: clientMetadata(origin).client_id,
            code_verifier: pending.verifier,
            resource,
          });
          const response = await fetchImpl(resolvedTokenEndpoint, {
            method: 'POST',
            redirect: 'error',
            signal: AbortSignal.timeout(3000),
            headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
            body,
          });
          if (!response.ok) {
            await response.body?.cancel();
            return send(401, { 'Content-Type': 'text/plain; charset=utf-8' }, 'token exchange failed');
          }
          token = await readBoundedOAuthJson(response);
        } catch {
          return send(503, { 'Content-Type': 'text/plain; charset=utf-8' }, 'authorization server unavailable');
        }
        if (typeof token?.access_token !== 'string' || !token.access_token) {
          return send(401, { 'Content-Type': 'text/plain; charset=utf-8' }, 'token exchange failed');
        }
        let identity;
        try {
          identity = await oauth.authenticate(`Bearer ${token.access_token}`);
        } catch (error) {
          const status = error instanceof GatewayAuthenticationError ? error.status : 401;
          return send(status, { 'Content-Type': 'text/plain; charset=utf-8' }, 'unauthorized');
        }
        if (!identity.scopes.includes('commander:read')) {
          return send(403, { 'Content-Type': 'text/plain; charset=utf-8' }, 'insufficient scope');
        }
        const sid = crypto.randomBytes(24).toString('base64url');
        sessions.set(sid, {
          identity,
          accessToken: token.access_token,
          csrf: pending.csrf,
          expires: now() + SESSION_MS,
        });
        res.writeHead(302, {
          Location: '/app',
          'Cache-Control': 'no-store',
          'Set-Cookie': cookieHeader(name, sid, { secure }),
        });
        res.end();
        return true;
      }

      if (req.method === 'POST' && url.pathname === '/app/logout') {
        const originHeader = typeof req.headers.origin === 'string' ? req.headers.origin : null;
        if (originHeader && originHeader !== origin) {
          return send(403, { 'Content-Type': 'text/plain; charset=utf-8' }, 'forbidden');
        }
        const raw = await ctx.readBody(req).catch(() => '');
        const params = new URLSearchParams(raw);
        if (!session || params.get('csrf') !== session.csrf) {
          return send(403, { 'Content-Type': 'text/plain; charset=utf-8' }, 'forbidden');
        }
        sessions.delete(sid);
        res.writeHead(302, {
          Location: '/',
          'Cache-Control': 'no-store',
          'Set-Cookie': cookieHeader(name, '', { secure, clear: true }),
        });
        res.end();
        return true;
      }

      if (req.method === 'GET' && (url.pathname === '/app' || url.pathname === '/app/api/snapshot')) {
        if (!this.loginEnabled) {
          return send(503, { 'Content-Type': 'text/plain; charset=utf-8' }, 'Operator login requires OAuth resource-server configuration');
        }
        if (!session) {
          if (url.pathname === '/app/api/snapshot') {
            return send(401, { 'Content-Type': 'application/json; charset=utf-8' }, JSON.stringify({ error: 'unauthorized' }));
          }
          res.writeHead(302, { Location: '/app/login', 'Cache-Control': 'no-store' });
          res.end();
          return true;
        }
        try {
          const refreshedIdentity = await oauth.authenticate(`Bearer ${session.accessToken}`);
          if (!sameGatewayIdentity(session.identity, refreshedIdentity)) {
            throw new GatewayAuthenticationError('session identity mismatch');
          }
          session.identity = refreshedIdentity;
        } catch {
          sessions.delete(sid);
          if (url.pathname === '/app/api/snapshot') {
            return send(401, { 'Content-Type': 'application/json; charset=utf-8' }, JSON.stringify({ error: 'unauthorized' }));
          }
          res.writeHead(302, { Location: '/app/login', 'Cache-Control': 'no-store' });
          res.end();
          return true;
        }
        if (!session.identity.scopes.includes('commander:read')) {
          sessions.delete(sid);
          if (url.pathname === '/app/api/snapshot') {
            return send(403, { 'Content-Type': 'application/json; charset=utf-8' }, JSON.stringify({ error: 'insufficient_scope' }));
          }
          res.writeHead(302, { Location: '/app/login', 'Cache-Control': 'no-store' });
          res.end();
          return true;
        }
        if (url.pathname === '/app') {
          return send(
            200,
            { 'Content-Type': 'text/html; charset=utf-8' },
            renderPage({
              page: 'app',
              origin,
              user: session.identity,
              csrf: session.csrf,
              mcpUrl,
              loginEnabled: true,
              identityProviderLabel,
            }),
          );
        }
        const snapshot = ctx.snapshot();
        return send(200, { 'Content-Type': 'application/json; charset=utf-8' }, JSON.stringify(snapshot));
      }

      return false;
    },
  };
}

export function operatorSnapshot({
  deviceId,
  health,
  mcpSessions,
  remoteRouter,
  taskSupervisor,
  now = Date.now,
}) {
  const limit = (items) => items.slice(0, 200);
  const value = (input, max = 512) =>
    (typeof input === 'string' || typeof input === 'number') && String(input).length <= max
      ? String(input)
      : null;
  const requiredValue = (input, fallback, max = 512) => value(input, max) ?? fallback;
  const date = (input) => {
    if (typeof input !== 'string' && typeof input !== 'number' && !(input instanceof Date)) return null;
    const parsed = new Date(input);
    return Number.isFinite(parsed.getTime()) ? parsed.toISOString() : null;
  };
  const status = value(health?.status ?? health?.runtime?.status);
  const normalizedHealth =
    status === 'healthy' || status === 'ok'
      ? 'healthy'
      : status === 'degraded' || status === 'stale'
        ? 'stale'
        : status === 'unhealthy' || status === 'error'
          ? 'unhealthy'
          : 'unknown';
  const availability = {
    health: health && typeof health === 'object' && status ? 'ready' : 'unavailable',
    devices: 'ready',
    sessions: mcpSessions && typeof mcpSessions[Symbol.iterator] === 'function' ? 'ready' : 'unavailable',
    jobs: typeof taskSupervisor?.listJobs === 'function' ? 'ready' : 'unavailable',
    audit: typeof taskSupervisor?.auditStore?.listRecent === 'function' ? 'ready' : 'unavailable',
  };
  const devices = [];
  const seen = new Set();
  function add(device) {
    const id = value(device?.device_id);
    if (!id || seen.has(id) || devices.length >= 200) return;
    seen.add(id);
    devices.push({
      device_id: id,
      health: requiredValue(device.health, 'unknown'),
      lifecycle: requiredValue(device.lifecycle, 'unknown'),
      route: requiredValue(device.route, 'unrouted'),
    });
  }
  add({ device_id: deviceId, health: normalizedHealth, lifecycle: 'active', route: 'local' });
  const registry = remoteRouter?.deviceRegistry;
  const registered = new Map();
  if (registry?.list) {
    try {
      for (const device of registry.list()) {
        const id = value(device?.device_id);
        if (id) registered.set(id, device);
      }
    } catch {
      availability.devices = 'unavailable';
    }
  }
  // A configured route is not evidence that its host is online. Populate the
  // route first so a registry entry cannot accidentally label it as local.
  if (remoteRouter?.routes) {
    try {
      for (const [id] of remoteRouter.routes) {
        const record = registered.get(id);
        add({
          device_id: id,
          health: record?.health ?? 'unknown',
          lifecycle: record?.lifecycle ?? 'unknown',
          route: 'remote',
        });
      }
    } catch {
      availability.devices = 'unavailable';
    }
  }
  for (const record of registered.values()) {
    add({ ...record, route: 'unrouted' });
  }
  let sessions = [];
  if (availability.sessions === 'ready') {
    try {
      sessions = limit([...mcpSessions]).map(([id, session]) => ({
        session_id: requiredValue(id, 'unknown'),
        created: date(session?.created),
        kind: value(session?.identity?.kind),
        sub: value(session?.identity?.sub),
      }));
    } catch {
      availability.sessions = 'unavailable';
      sessions = [];
    }
  }
  let jobs = [];
  try {
    if (availability.jobs === 'ready') {
      const listed = taskSupervisor.listJobs({ device_id: deviceId });
      if (!Array.isArray(listed)) throw new TypeError('Invalid jobs source');
      jobs = limit(listed).map(publicJob).filter(Boolean).map((job) => ({
        job_id: value(job.job_id),
        session_id: value(job.session_id),
        device_id: value(job.device_id),
        state: value(job.state),
      }));
    }
  } catch {
    availability.jobs = 'unavailable';
    jobs = [];
  }
  let audit = [];
  const store = taskSupervisor?.auditStore;
  try {
    if (availability.audit === 'ready') {
      const listed = store.listRecent(200);
      if (!Array.isArray(listed)) throw new TypeError('Invalid audit source');
      audit = limit(listed).map(publicAuditEvent).filter(Boolean).map((event) => ({
        ...event,
        audit_id: value(event.audit_id),
        ts: date(event.ts),
        type: value(event.type),
        action: value(event.action),
        status: value(event.status),
        device_id: value(event.device_id),
        session_id: value(event.session_id),
        principal: value(event.principal),
        redacted_summary: requiredValue(event.redacted_summary, '', 4096),
      }));
    }
  } catch {
    availability.audit = 'unavailable';
    audit = [];
  }
  return boundSnapshot({
    schema_version: 1,
    observed_at: new Date(now()).toISOString(),
    availability,
    health: {
      ok: health?.ok === true,
      status,
      service: requiredValue(health?.service, 'chefgroep-commander-gateway'),
      device_id: requiredValue(deviceId, 'unknown'),
      auth_required: health?.auth_required === true,
    },
    devices,
    sessions,
    jobs,
    audit,
  });
}

function boundSnapshot(snapshot) {
  const sections = ['devices', 'sessions', 'jobs', 'audit'];
  const bounded = {
    ...snapshot,
    devices: [],
    sessions: [],
    jobs: [],
    audit: [],
  };
  let bytes = Buffer.byteLength(JSON.stringify(bounded), 'utf8');
  const rows = Math.max(...sections.map((name) => snapshot[name].length));
  for (let index = 0; index < rows; index += 1) {
    for (const name of sections) {
      const row = snapshot[name][index];
      if (row === undefined) continue;
      const rowBytes = Buffer.byteLength(JSON.stringify(row), 'utf8');
      const separatorBytes = bounded[name].length ? 1 : 0;
      if (bytes + separatorBytes + rowBytes > SNAPSHOT_MAX_BYTES) continue;
      bounded[name].push(row);
      bytes += separatorBytes + rowBytes;
    }
  }
  return bounded;
}
