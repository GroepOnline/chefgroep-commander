import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { GatewayAuthenticationError } from './oauth.mjs';
import { redact } from '../../audit/src/redact.js';

const UI_ROOT = new URL('../ui/', import.meta.url);
const SESSION_MS = 12 * 60 * 60 * 1000;
const LOGIN_MS = 10 * 60 * 1000;
const ASSET_CACHE = 'public, max-age=300';

const ICONS = Object.freeze({
  plug: 'm7 17-5-5 5-5M17 7l5 5-5 5M8 12h8',
  monitor: 'M8 21h8M12 17v4M3 7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z',
  health: 'M22 12h-4l-3 9L9 3l-3 9H2',
  list: 'M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01',
  shield: 'M20 13c0 5-3.5 7.5-8 10-4.5-2.5-8-5-8-10V6l8-3 8 3Z',
  terminal: 'm4 17 6-5-6-5M12 19h8',
});

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function parseCookies(header) {
  const out = Object.create(null);
  if (typeof header !== 'string' || !header) return out;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 1) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (name) out[name] = decodeURIComponent(value);
  }
  return out;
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

function requestOrigin(req, fallbackHost) {
  const host = typeof req.headers.host === 'string' ? req.headers.host.trim() : fallbackHost;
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
    'Referrer-Policy': 'no-referrer',
    'X-Frame-Options': 'DENY',
    ...(origin ? { 'X-Commander-Origin': origin } : {}),
  };
}

function icon(name) {
  const d = ICONS[name];
  return `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
}

function layout({ title, body, origin, nav = 'home', user = null, csrf = null, loginEnabled = false, mcpUrl }) {
  const login = user
    ? `<form class="logout" method="post" action="/app/logout"><input type="hidden" name="csrf" value="${escapeHtml(csrf)}"><button class="btn" type="submit">Uitloggen</button></form>`
    : loginEnabled
      ? `<a class="btn primary" href="/app/login">Inloggen</a>`
      : '';
  const appNav =
    loginEnabled || user
      ? `<a href="/app" ${nav === 'app' ? 'aria-current="page"' : ''}>Overzicht</a>`
      : '';
  const mcp = mcpUrl || `${origin}/mcp`;
  return `<!doctype html>
<html lang="nl">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="color-scheme" content="light dark">
  <title>${escapeHtml(title)}</title>
  <link rel="stylesheet" href="/ui/connect.css">
</head>
<body>
  <a class="skip" href="#main">Naar inhoud</a>
  <header class="top">
    <a class="brand" href="/">${icon('terminal')}<span>Commander</span></a>
    <nav aria-label="Hoofd">
      <a href="/" ${nav === 'home' ? 'aria-current="page"' : ''}>Start</a>
      <a href="/connect" ${nav === 'connect' ? 'aria-current="page"' : ''}>Clients koppelen</a>
      ${appNav}
    </nav>
    ${login}
  </header>
  <main id="main">${body}</main>
  <footer class="foot">
    <p>ChefGroep Commander · MCP op <code class="mono">${escapeHtml(mcp)}</code></p>
  </footer>
  <script src="/ui/connect.js" defer></script>
</body>
</html>`;
}

function clientCard(id, title, steps, snippet) {
  return `<article class="sgroup" id="${escapeHtml(id)}">
    <header class="row"><h3>${escapeHtml(title)}</h3></header>
    <ol class="steps">${steps.map((step) => `<li>${step}</li>`).join('')}</ol>
    ${snippet ? `<pre class="mono"><code data-copy>${escapeHtml(snippet)}</code></pre><button class="btn" type="button" data-copy-from>Kopieer</button>` : ''}
  </article>`;
}

function landingPage({ mcpUrl, origin, loginEnabled }) {
  const body = `
    <section class="hero">
      <p class="caps">Uitvoeringssubstraat</p>
      <h1>Commander, vanaf de client die je al gebruikt</h1>
      <p class="lede">Koppel Claude, ChatGPT, Cursor of Codex over Streamable HTTP. De eerste verbinding vraagt ChefGroep Auth. Apparaten blijven privé; dit proces is alleen de voordeur.</p>
      <p class="url-line"><span class="caps">MCP-URL</span> <code class="mono" data-copy>${escapeHtml(mcpUrl)}</code> <button class="btn" type="button" data-copy-from>Kopieer</button></p>
      <p class="actions">
        <a class="btn primary" href="/connect">Clients koppelen</a>
        ${loginEnabled ? '<a class="btn" href="/app">Ingelogd overzicht</a>' : ''}
      </p>
    </section>
    <section class="sgroup">
      <div class="row">${icon('plug')}<div><strong>Eerst de client</strong><p>Je MCP-client volgt OAuth 2.1: protected-resource metadata, ChefGroep Auth, PKCE, token met audience van deze Commander.</p></div></div>
      <div class="row">${icon('shield')}<div><strong>Dan jij</strong><p>Jij logt in bij ChefGroep Auth. Dat is een andere sessie dan het token van de client.</p></div></div>
      <div class="row">${icon('monitor')}<div><strong>Daarna kijken</strong><p>Het overzicht toont apparaten, sessies, taken en audit. Alleen lezen in deze versie.</p></div></div>
    </section>`;
  return layout({ title: 'Commander', body, origin, nav: 'home', loginEnabled, mcpUrl });
}

function connectPage({ mcpUrl, origin, loginEnabled }) {
  const cursorJson = `{
  "mcpServers": {
    "chefgroep-commander": {
      "url": ${JSON.stringify(mcpUrl)}
    }
  }
}`;
  const body = `
    <header class="page-head">
      <p class="caps">Koppelen</p>
      <h1>Je client aan Commander</h1>
      <p>Zet deze URL in de connector. Bij de eerste verbinding opent de client ChefGroep Auth. Jij keurt de toegang goed.</p>
      <p class="url-line"><code class="mono" data-copy>${escapeHtml(mcpUrl)}</code> <button class="btn" type="button" data-copy-from>Kopieer</button></p>
    </header>
    ${clientCard('claude', 'Claude', [
      'In claude.ai of Claude Desktop: Settings, Connectors, Add custom connector.',
      `URL: <code class="mono">${escapeHtml(mcpUrl)}</code>`,
      'Voltooi de ChefGroep Auth-login in de browser.',
      'Claude Code: <code class="mono">claude mcp add --transport http chefgroep-commander ' + escapeHtml(mcpUrl) + '</code>',
    ])}
    ${clientCard('chatgpt', 'ChatGPT', [
      'Settings, Apps &amp; Connectors, Advanced, Developer mode.',
      'Create connector, Streamable HTTP, dezelfde MCP-URL.',
      'Installeer, autoriseer, en wacht tot ChefGroep Auth klaar is.',
    ])}
    ${clientCard('cursor', 'Cursor', [
      'Project of user <code class="mono">mcp.json</code> aanvullen met de URL hieronder.',
      'Cursor start OAuth bij de eerste tool-call. Geen stdio voor deze remote path.',
    ], cursorJson)}
    ${clientCard('codex', 'Codex', [
      'Remote MCP over Streamable HTTP, dezelfde URL.',
      'Lokaal blijft stdio mogelijk; deze pagina is de remote connector.',
    ])}
    ${clientCard('generic', 'Andere MCP-client', [
      'Transport: Streamable HTTP, enkel <code class="mono">POST /mcp</code>.',
      'Discovery: <code class="mono">/.well-known/oauth-protected-resource/mcp</code>.',
      'Authorization server: ChefGroep Auth. PKCE S256. Resource-parameter = deze MCP-URL.',
    ])}`;
  return layout({ title: 'Clients koppelen · Commander', body, origin, nav: 'connect', loginEnabled, mcpUrl });
}

function dashboardPage({ origin, user, csrf, mcpUrl }) {
  const body = `
    <header class="page-head">
      <p class="caps">Overzicht</p>
      <h1>Wat er nu draait</h1>
      <p>Ingelogd als <span class="mono">${escapeHtml(user.sub)}</span>. Alleen lezen. Client-tokens staan niet in deze pagina.</p>
    </header>
    <p id="status" class="status" data-live>Laden</p>
    <section class="grid" aria-live="polite">
      <section class="panel" id="health"><h2>${icon('health')} Gezondheid</h2><div data-panel="health"></div></section>
      <section class="panel" id="devices"><h2>${icon('monitor')} Apparaten</h2><div data-panel="devices"></div></section>
      <section class="panel" id="sessions"><h2>${icon('plug')} Sessies</h2><div data-panel="sessions"></div></section>
      <section class="panel" id="jobs"><h2>${icon('list')} Taken</h2><div data-panel="jobs"></div></section>
      <section class="panel" id="audit"><h2>${icon('shield')} Audit</h2><div data-panel="audit"></div></section>
    </section>`;
  return layout({ title: 'Overzicht · Commander', body, origin, nav: 'app', user, csrf, loginEnabled: true, mcpUrl });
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
} = {}) {
  const sessions = new Map();
  const logins = new Map();
  const assets = new Map([
    ['/ui/connect.css', { type: 'text/css; charset=utf-8', body: readFileSync(new URL('connect.css', UI_ROOT), 'utf8') }],
    ['/ui/connect.js', { type: 'text/javascript; charset=utf-8', body: readFileSync(new URL('connect.js', UI_ROOT), 'utf8') }],
  ]);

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
    loginEnabled: Boolean(oauth && authorizationServer && resource),
    async handle(req, res, url, ctx) {
      if (!enabled) return false;
      const origin = requestOrigin(req, ctx.host);
      if (!origin) return false;
      const secure = origin.startsWith('https:');
      const mcpUrl = resource || `${origin}/mcp`;
      const authOrigin = authorizationServer ? new URL(authorizationServer).origin : null;
      const cookies = parseCookies(req.headers.cookie);
      const name = cookieName(secure);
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
        const html =
          url.pathname === '/'
            ? landingPage({ mcpUrl, origin, loginEnabled: this.loginEnabled })
            : connectPage({ mcpUrl, origin, loginEnabled: this.loginEnabled });
        return send(200, { 'Content-Type': 'text/html; charset=utf-8' }, html);
      }

      const session = sessions.get(cookies[name]);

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
          'Referrer-Policy': 'no-referrer',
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
          const endpoint = tokenEndpoint || new URL('/oauth/token', authorizationServer).href;
          const response = await fetchImpl(endpoint, {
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
          token = await response.json();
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
        sessions.delete(cookies[name]);
        res.writeHead(302, {
          Location: '/',
          'Set-Cookie': cookieHeader(name, '', { secure, clear: true }),
        });
        res.end();
        return true;
      }

      if (url.pathname === '/app' || url.pathname === '/app/api/snapshot') {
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
          session.identity = await oauth.authenticate(`Bearer ${session.accessToken}`);
        } catch {
          sessions.delete(cookies[name]);
          if (url.pathname === '/app/api/snapshot') {
            return send(401, { 'Content-Type': 'application/json; charset=utf-8' }, JSON.stringify({ error: 'unauthorized' }));
          }
          res.writeHead(302, { Location: '/app/login', 'Cache-Control': 'no-store' });
          res.end();
          return true;
        }
        if (url.pathname === '/app') {
          return send(
            200,
            { 'Content-Type': 'text/html; charset=utf-8' },
            dashboardPage({ origin, user: session.identity, csrf: session.csrf, mcpUrl }),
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
}) {
  const devices = [];
  const seen = new Set();
  function add(device) {
    if (!device?.device_id || seen.has(device.device_id)) return;
    seen.add(device.device_id);
    devices.push({
      device_id: device.device_id,
      health: device.health ?? 'unknown',
      lifecycle: device.lifecycle ?? 'active',
      route: device.route ?? 'local',
    });
  }
  add({ device_id: deviceId, health: health?.runtime?.status === 'ok' || health?.ok ? 'healthy' : 'unknown', route: 'local' });
  const registry = remoteRouter?.deviceRegistry;
  if (registry?.list) {
    for (const device of registry.list()) add(device);
  }
  if (remoteRouter?.routes) {
    for (const [id] of remoteRouter.routes) add({ device_id: id, route: 'remote' });
  }
  const sessions = [...(mcpSessions ?? [])].map(([id, session]) => ({
    session_id: id,
    created: session.created ?? null,
    kind: session.identity?.kind ?? null,
    sub: session.identity?.sub ?? null,
  }));
  let jobs = [];
  try {
    jobs = (taskSupervisor?.listJobs?.({ device_id: deviceId }) ?? []).map(publicJob).filter(Boolean);
  } catch {
    jobs = [];
  }
  let audit = [];
  const store = taskSupervisor?.auditStore;
  try {
    if (store?.listRecent) audit = store.listRecent(40).map(publicAuditEvent).filter(Boolean);
  } catch {
    audit = [];
  }
  return {
    health: {
      ok: Boolean(health?.ok),
      status: health?.status ?? health?.runtime?.status ?? null,
      service: health?.service ?? 'chefgroep-commander-gateway',
      device_id: deviceId,
      auth_required: Boolean(health?.auth_required),
    },
    devices,
    sessions,
    jobs,
    audit,
  };
}
