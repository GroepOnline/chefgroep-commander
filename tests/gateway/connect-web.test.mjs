import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import os from 'node:os';
import http from 'node:http';
import test from 'node:test';
import { createGateway } from '../../packages/gateway/src/server.mjs';
import { operatorSnapshot, publicAuditEvent } from '../../packages/gateway/src/web-app.mjs';

const RESOURCE = 'https://commander.example/mcp';
const ISSUER = 'https://identity.example';
const CLIENT_ID = 'https://commander.example/oauth/client.json';
const SERVICE_TOKEN = crypto.randomBytes(32).toString('base64url');
const ACCESS = 'operator-access-token-not-for-html';

function active() {
  return {
    active: true,
    sub: 'operator',
    plane: 'internal',
    scope: 'commander:read',
    aud: RESOURCE,
    exp: Math.floor(Date.now() / 1000) + 300,
  };
}

function oauth(fetchImpl) {
  return {
    resource: RESOURCE,
    authorizationServer: ISSUER,
    introspectionUrl: `${ISSUER}/v1/introspect`,
    serviceToken: SERVICE_TOKEN,
    plane: 'internal',
    fetchImpl,
  };
}

async function listen(t, extra = {}) {
  const calls = [];
  const fetchImpl =
    extra.fetchImpl ??
    (async (url, init) => {
      calls.push({ url: String(url), body: init?.body ? String(init.body) : null });
      if (String(url) === `${ISSUER}/oauth/token`) {
        return Response.json({ access_token: ACCESS });
      }
      return Response.json(active());
    });
  const gateway = createGateway({
    deviceId: 'connect-device',
    cwd: os.tmpdir(),
    oauth: oauth(fetchImpl),
    webTokenEndpoint: `${ISSUER}/oauth/token`,
    webClientId: CLIENT_ID,
    ...extra,
  });
  const address = await gateway.listen();
  t.after(() => gateway.close());
  return { ...address, origin: `http://${address.host}:${address.port}`, gateway, calls };
}

function cookie(response) {
  const header = response.headers.getSetCookie?.() ?? response.headers.get('set-cookie');
  const raw = Array.isArray(header) ? header[0] : header;
  return raw?.split(';')[0] ?? null;
}

function assetBasePath(html) {
  const entry = /<script type="module" src="(\/ui\/[a-f0-9]{64})\/connect\.js"><\/script>/.exec(
    html
  );
  assert.ok(entry, 'HTML must name a content-versioned module graph');
  assert.ok(html.includes(`<link rel="stylesheet" href="${entry[1]}/connect.css">`));
  return entry[1];
}

test('landing and connect pages advertise the resource URL without secrets or inline script', async (t) => {
  const { origin } = await listen(t);
  const home = await fetch(origin + '/');
  assert.equal(home.status, 200);
  const html = await home.text();
  assert.match(html, /lang="nl"/);
  assert.match(html, /Clients koppelen/);
  assert.match(html, new RegExp(RESOURCE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.doesNotMatch(html, new RegExp(SERVICE_TOKEN));
  assert.doesNotMatch(html, /<script[^>]*>[^<]+/i);
  const assetBase = assetBasePath(html);
  assert.equal(home.headers.get('referrer-policy'), 'same-origin');
  assert.match(home.headers.get('content-security-policy'), /script-src 'self'/);
  assert.doesNotMatch(home.headers.get('content-security-policy'), /unsafe-inline/);
  const connect = await fetch(origin + '/connect');
  const body = await connect.text();
  assert.equal(assetBasePath(body), assetBase);
  assert.match(body, /Claude/);
  assert.match(body, /ChatGPT/);
  assert.match(body, /Cursor/);
  assert.match(body, /Codex/);
  assert.match(body, /Andere MCP-client/);
  const css = await fetch(`${origin}${assetBase}/connect.css`);
  assert.equal(css.status, 200);
  assert.match(await css.text(), /#285dc0/i);
  const js = await fetch(`${origin}${assetBase}/connect.js`);
  assert.equal(js.status, 200);
  assert.match(await js.text(), /from '.\/snapshot\.mjs'/);
  assert.equal((await fetch(origin + '/ui/snapshot.mjs')).status, 200);
  assert.equal((await fetch(origin + '/ui/components.mjs')).status, 200);
  assert.equal((await fetch(origin + '/ui/unknown.mjs')).status, 404);
  const client = await fetch(origin + '/oauth/client.json');
  assert.equal(client.status, 200);
  const metadata = await client.json();
  assert.equal(metadata.client_id, CLIENT_ID);
  assert.deepEqual(metadata.redirect_uris, [`${origin}/app/callback`]);
});

test('operator asset namespaces bind every served body and reject unknown versions', async (t) => {
  const { origin } = await listen(t);
  const home = await fetch(origin + '/');
  assert.equal(home.headers.get('cache-control'), 'no-store');
  const assetBase = assetBasePath(await home.text());
  const manifest = [];
  for (const name of ['connect.css', 'connect.js', 'snapshot.mjs', 'components.mjs']) {
    const versioned = await fetch(`${origin}${assetBase}/${name}`);
    const legacy = await fetch(`${origin}/ui/${name}`);
    assert.equal(versioned.status, 200);
    assert.equal(legacy.status, 200);
    assert.equal(versioned.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    assert.equal(legacy.headers.get('cache-control'), 'no-store');
    assert.equal(versioned.headers.get('content-type'), legacy.headers.get('content-type'));
    const body = await versioned.text();
    assert.equal(body, await legacy.text());
    manifest.push([`/ui/${name}`, versioned.headers.get('content-type'), body]);
  }
  const digest = crypto.createHash('sha256').update(JSON.stringify(manifest)).digest('hex');
  assert.equal(assetBase, `/ui/${digest}`, 'version must bind CSS and all three served modules');
  for (const route of [
    `/ui/${'0'.repeat(64)}/connect.js`,
    '/ui/not-a-version/components.mjs',
    `${assetBase}/unknown.mjs`,
    `${assetBase}/connect.js/extra`,
    `${assetBase}/%2e%2e%2fconnect.js`,
  ]) {
    const missing = await fetch(origin + route);
    assert.equal(missing.status, 404, route);
    assert.equal(missing.headers.get('cache-control'), 'no-store');
  }
  const callbackError = await fetch(origin + '/app/callback');
  assert.equal(callbackError.status, 400);
  assert.equal(callbackError.headers.get('cache-control'), 'no-store');
  assert.equal(assetBasePath(await callbackError.text()), assetBase);
  const unregistered = await listen(t, { webClientId: null });
  const setupError = await fetch(unregistered.origin + '/app/login');
  assert.equal(setupError.status, 503);
  assert.equal(assetBasePath(await setupError.text()), assetBase);
});

test('public operator OAuth metadata uses configured HTTPS domain behind a loopback tunnel', async (t) => {
  const { origin } = await listen(t, { appUi: true, appDomain: 'https://commander.example' });
  const headers = { Host: 'commander.example', 'X-Forwarded-Proto': 'http' };
  const request = (path) =>
    new Promise((resolve, reject) => {
      const req = http.get(origin + path, { headers }, (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            body: Buffer.concat(chunks).toString('utf8'),
          })
        );
        res.on('error', reject);
      });
      req.on('error', reject);
    });
  const metadataResponse = await request('/oauth/client.json');
  assert.equal(metadataResponse.status, 200);
  const metadata = JSON.parse(metadataResponse.body);
  assert.equal(metadata.client_id, 'https://commander.example/oauth/client.json');
  assert.deepEqual(metadata.redirect_uris, ['https://commander.example/app/callback']);
  // An explicit default port on Host still names the configured public origin;
  // normalizing it must not fall back to the untrusted tunnel transport.
  headers.Host = 'commander.example:443';
  const defaultPort = await request('/oauth/client.json');
  assert.equal(defaultPort.status, 200);
  assert.equal(
    JSON.parse(defaultPort.body).client_id,
    'https://commander.example/oauth/client.json'
  );
  // Authority-embedded Host components must not be accepted as an origin.
  for (const hostile of [
    'u@commander.example',
    'commander.example/path',
    'commander.example?q=1',
    'commander.example#frag',
  ]) {
    headers.Host = hostile;
    const res = await request('/oauth/client.json');
    assert.equal(res.status, 400, `Host "${hostile}" must be rejected`);
  }
  headers.Host = 'commander.example';
  const login = await request('/app/login');
  assert.equal(login.status, 302);
  const authorize = new URL(login.headers.location);
  assert.equal(authorize.searchParams.get('client_id'), metadata.client_id);
  assert.equal(authorize.searchParams.get('redirect_uri'), metadata.redirect_uris[0]);
  const local = await (await fetch(origin + '/oauth/client.json')).json();
  assert.equal(local.client_id, CLIENT_ID);
});

test('operator login uses PKCE, stores a cookie session, and keeps the token out of HTML', async (t) => {
  const { origin, calls } = await listen(t);
  const login = await fetch(origin + '/app/login', { redirect: 'manual' });
  assert.equal(login.status, 302);
  const authorize = new URL(login.headers.get('location'));
  assert.equal(authorize.origin, ISSUER);
  assert.equal(authorize.pathname, '/authorize');
  assert.equal(authorize.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(authorize.searchParams.get('resource'), RESOURCE);
  assert.equal(authorize.searchParams.get('scope'), 'commander:read');
  assert.equal(authorize.searchParams.get('client_id'), CLIENT_ID);
  const callback = await fetch(
    `${origin}/app/callback?code=test-code&state=${authorize.searchParams.get('state')}&iss=${encodeURIComponent(ISSUER)}`,
    { redirect: 'manual', headers: { Cookie: cookie(login) } }
  );
  assert.equal(callback.status, 302);
  assert.equal(callback.headers.get('location'), '/app');
  const sessionCookie = cookie(callback);
  assert.match(sessionCookie, /^commander-web=/);
  const dashboard = await fetch(origin + '/app', { headers: { Cookie: sessionCookie } });
  assert.equal(dashboard.status, 200);
  const page = await dashboard.text();
  assert.equal(assetBasePath(page), assetBasePath(await (await fetch(origin + '/')).text()));
  assert.match(page, /operator/);
  assert.doesNotMatch(page, new RegExp(ACCESS));
  assert.doesNotMatch(page, new RegExp(SERVICE_TOKEN));
  const snapshot = await fetch(origin + '/app/api/snapshot', {
    headers: { Cookie: sessionCookie },
  });
  assert.equal(snapshot.status, 200);
  const data = await snapshot.json();
  assert.equal(data.schema_version, 1);
  assert.ok(Number.isFinite(Date.parse(data.observed_at)));
  assert.equal(data.availability.health, 'ready');
  assert.equal(data.health.device_id, 'connect-device');
  assert.equal(data.devices[0].device_id, 'connect-device');
  assert.equal(JSON.stringify(data).includes(ACCESS), false);
  assert.ok(
    calls.some(
      (item) => item.url === `${ISSUER}/oauth/token` && item.body.includes('code_verifier=')
    )
  );
});

test('existing operator session is deleted when refreshed identity loses read scope', async (t) => {
  let scope = 'commander:read';
  let clock = Date.now();
  const { origin } = await listen(t, {
    fetchImpl: async (url) =>
      String(url) === `${ISSUER}/oauth/token`
        ? Response.json({ access_token: ACCESS })
        : Response.json({
            ...active(),
            scope,
            exp: Math.floor(clock / 1000) + 300,
          }),
  });
  const login = await fetch(origin + '/app/login', { redirect: 'manual' });
  const authorize = new URL(login.headers.get('location'));
  const callback = await fetch(
    `${origin}/app/callback?code=test-code&state=${authorize.searchParams.get('state')}&iss=${encodeURIComponent(ISSUER)}`,
    { redirect: 'manual', headers: { Cookie: cookie(login) } }
  );
  const sessionCookie = cookie(callback);
  assert.equal(
    (await fetch(origin + '/app/api/snapshot', { headers: { Cookie: sessionCookie } })).status,
    200
  );
  clock += 60_000;
  scope = 'commander:execute';
  assert.equal(
    (await fetch(origin + '/app/api/snapshot', { headers: { Cookie: sessionCookie } })).status,
    403
  );
  scope = 'commander:read';
  assert.equal(
    (await fetch(origin + '/app/api/snapshot', { headers: { Cookie: sessionCookie } })).status,
    401
  );
});

for (const route of ['/app', '/app/api/snapshot']) {
  test(`operator ${route} invalidates a cookie when the authenticated subject changes`, async (t) => {
    let subject = 'operator';
    const { origin } = await listen(t, {
      fetchImpl: async (url) =>
        String(url) === `${ISSUER}/oauth/token`
          ? Response.json({ access_token: ACCESS })
          : Response.json({ ...active(), sub: subject }),
    });
    const login = await fetch(`${origin}/app/login`, { redirect: 'manual' });
    const state = new URL(login.headers.get('location')).searchParams.get('state');
    const callback = await fetch(
      `${origin}/app/callback?code=test-code&state=${state}&iss=${encodeURIComponent(ISSUER)}`,
      {
        redirect: 'manual',
        headers: { Cookie: cookie(login) },
      }
    );
    const headers = { Cookie: cookie(callback) };
    subject = 'another-operator';
    const denied = await fetch(`${origin}${route}`, { headers, redirect: 'manual' });
    assert.equal(denied.status, route === '/app' ? 302 : 401);
    if (route === '/app') assert.equal(denied.headers.get('location'), '/app/login');
    assert.doesNotMatch(await denied.text(), /another-operator/);
    subject = 'operator';
    assert.equal((await fetch(`${origin}/app/api/snapshot`, { headers })).status, 401);
  });
}

test('operator pages use an injected provider label and malformed cookies fail closed', async (t) => {
  const { origin } = await listen(t, { identityProviderLabel: 'Example Identity' });
  const page = await (await fetch(origin + '/')).text();
  assert.match(page, /Example Identity/);
  assert.doesNotMatch(page, /ChefGroep Auth/);
  const response = await fetch(origin + '/app', {
    headers: { Cookie: 'other=value; commander-web=%E0%A4%A' },
    redirect: 'manual',
  });
  assert.equal(response.status, 302);
  assert.equal(response.headers.get('location'), '/app/login');
});

test('operator snapshot bounds rows and marks failed or missing sources unavailable', () => {
  const snapshot = operatorSnapshot({
    deviceId: 'device-1',
    health: { status: 'degraded', ok: true, service: 'gateway', auth_required: true },
    mcpSessions: new Map(
      Array.from({ length: 205 }, (_, index) => [
        `session-${index}`,
        {
          created: index === 0 ? 'not-a-date' : '2026-09-24T10:00:00.000Z',
          identity: { kind: 'oauth', sub: `user-${index}` },
        },
      ])
    ),
    remoteRouter: {
      deviceRegistry: {
        list() {
          throw new Error('registry down');
        },
      },
      routes: new Map([['remote-1', {}]]),
    },
    taskSupervisor: {
      listJobs() {
        throw new Error('jobs down');
      },
      auditStore: {
        listRecent() {
          throw new Error('audit down');
        },
      },
    },
    now: () => Date.parse('2026-09-24T12:00:00.000Z'),
  });
  assert.equal(snapshot.observed_at, '2026-09-24T12:00:00.000Z');
  assert.equal(snapshot.health.status, 'degraded');
  assert.equal(snapshot.devices[0].health, 'stale');
  assert.equal(snapshot.sessions.length, 200);
  assert.equal(snapshot.sessions[0].created, null);
  assert.equal(snapshot.availability.devices, 'unavailable');
  assert.equal(snapshot.availability.jobs, 'unavailable');
  assert.equal(snapshot.availability.audit, 'unavailable');
  assert.deepEqual(snapshot.jobs, []);
  assert.deepEqual(snapshot.audit, []);
});

test('operator inventory distinguishes routed remote machines from unrouted registrations', () => {
  const snapshot = operatorSnapshot({
    deviceId: 'dev_gateway',
    health: { ok: true, status: 'healthy' },
    remoteRouter: {
      routes: new Map([['dev_remote', 'https://private.example/mcp']]),
      deviceRegistry: {
        list: () => [
          { device_id: 'dev_remote', health: 'offline', lifecycle: 'maintenance' },
          { device_id: 'dev_orphan', health: 'healthy', lifecycle: 'active' },
        ],
      },
    },
  });
  assert.deepEqual(
    snapshot.devices.map(({ device_id, health, route }) => [device_id, health, route]),
    [
      ['dev_gateway', 'healthy', 'local'],
      ['dev_remote', 'offline', 'remote'],
      ['dev_orphan', 'healthy', 'unrouted'],
    ]
  );
  assert.equal(snapshot.devices[1].lifecycle, 'maintenance');
});

test('operator snapshot deterministically stays below the browser one MiB boundary', () => {
  const hostile = '\u0000'.repeat(4096);
  const records = Array.from({ length: 200 }, (_, index) => ({
    audit_id: `${index}-${hostile}`,
    ts: '2026-09-24T10:00:00.000Z',
    type: hostile,
    action: hostile,
    status: hostile,
    device_id: hostile,
    session_id: hostile,
    principal: hostile,
    redacted_summary: hostile,
  }));
  const input = {
    deviceId: hostile.slice(0, 512),
    health: { status: 'healthy', service: hostile.slice(0, 512) },
    mcpSessions: new Map(
      Array.from({ length: 200 }, (_, index) => [
        `${index}-${hostile}`,
        { created: '2026-09-24T10:00:00.000Z', identity: { kind: hostile, sub: hostile } },
      ])
    ),
    remoteRouter: {
      deviceRegistry: {
        list: () =>
          Array.from({ length: 200 }, (_, index) => ({
            device_id: `${index}-${hostile}`,
            health: hostile,
            lifecycle: hostile,
            route: hostile,
          })),
      },
    },
    taskSupervisor: {
      listJobs: () =>
        Array.from({ length: 200 }, (_, index) => ({
          job_id: `${index}-${hostile}`,
          session_id: hostile,
          device_id: hostile,
          state: hostile,
        })),
      auditStore: { listRecent: () => records },
    },
    now: () => Date.parse('2026-09-24T12:00:00.000Z'),
  };
  const snapshot = operatorSnapshot(input);
  const serialized = JSON.stringify(snapshot);
  assert.ok(Buffer.byteLength(serialized, 'utf8') < 1024 * 1024);
  assert.equal(snapshot.schema_version, 1);
  assert.deepEqual(snapshot.availability, {
    health: 'ready',
    devices: 'ready',
    sessions: 'ready',
    jobs: 'ready',
    audit: 'ready',
  });
  assert.ok(snapshot.devices.length > 0);
  assert.ok(snapshot.sessions.length > 0);
  assert.ok(snapshot.jobs.length > 0);
  assert.ok(snapshot.audit.length > 0);
  assert.deepEqual(snapshot, operatorSnapshot(input));
});

test('dashboard snapshot reuses redacted audit fields and logout requires CSRF', async (t) => {
  const supervisor = {
    listJobs() {
      return [{ job_id: 'job_1', session_id: 'ses_1', state: 'exited', stdout: ACCESS }];
    },
    auditStore: {
      listRecent() {
        return [
          {
            audit_id: 'aud_1',
            ts: '2026-09-24T00:00:00.000Z',
            type: 'gateway.request',
            action: 'list',
            status: 'ok',
            device_id: 'connect-device',
            session_id: 'ses_1',
            principal: 'oauth:["internal","operator"]',
            redacted_summary: `Bearer ${ACCESS} used`,
          },
        ];
      },
    },
  };
  const { origin } = await listen(t, { taskSupervisor: supervisor });
  const login = await fetch(origin + '/app/login', { redirect: 'manual' });
  const authorize = new URL(login.headers.get('location'));
  const callback = await fetch(
    `${origin}/app/callback?code=test-code&state=${authorize.searchParams.get('state')}&iss=${encodeURIComponent(ISSUER)}`,
    { redirect: 'manual', headers: { Cookie: cookie(login) } }
  );
  const sessionCookie = cookie(callback);
  const snapshot = await fetch(origin + '/app/api/snapshot', {
    headers: { Cookie: sessionCookie },
  });
  const data = await snapshot.json();
  assert.deepEqual(data.jobs, [
    { job_id: 'job_1', session_id: 'ses_1', device_id: null, state: 'exited' },
  ]);
  assert.equal(data.audit[0].redacted_summary, 'Bearer [REDACTED] used');
  assert.equal(JSON.stringify(data).includes(ACCESS), false);
  const denied = await fetch(origin + '/app/logout', {
    method: 'POST',
    headers: { Cookie: sessionCookie, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'csrf=wrong',
    redirect: 'manual',
  });
  assert.equal(denied.status, 403);
  const page = await (await fetch(origin + '/app', { headers: { Cookie: sessionCookie } })).text();
  const csrf = /name="csrf" value="([^"]+)"/.exec(page)[1];
  const crossOrigin = await fetch(origin + '/app/logout', {
    method: 'POST',
    headers: {
      Cookie: sessionCookie,
      Origin: 'https://attacker.example',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: `csrf=${csrf}`,
    redirect: 'manual',
  });
  assert.equal(crossOrigin.status, 403);
  assert.equal(
    (await fetch(origin + '/app/api/snapshot', { headers: { Cookie: sessionCookie } })).status,
    200
  );
  const loggedOut = await fetch(origin + '/app/logout', {
    method: 'POST',
    headers: {
      Cookie: sessionCookie,
      Origin: origin,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: `csrf=${csrf}`,
    redirect: 'manual',
  });
  assert.equal(loggedOut.status, 302);
  assert.equal(
    (await fetch(origin + '/app/api/snapshot', { headers: { Cookie: sessionCookie } })).status,
    401
  );
});

test('logout origin edge cases are pinned (null and sibling origins rejected, missing origin allowed)', async (t) => {
  const supervisor = {
    listJobs() {
      return [];
    },
    auditStore: {
      listRecent() {
        return [];
      },
    },
  };
  const { origin } = await listen(t, { taskSupervisor: supervisor });
  const login = await fetch(origin + '/app/login', { redirect: 'manual' });
  const authorize = new URL(login.headers.get('location'));
  const callback = await fetch(
    `${origin}/app/callback?code=test-code&state=${authorize.searchParams.get('state')}&iss=${encodeURIComponent(ISSUER)}`,
    { redirect: 'manual', headers: { Cookie: cookie(login) } }
  );
  const sessionCookie = cookie(callback);
  const page = await (await fetch(origin + '/app', { headers: { Cookie: sessionCookie } })).text();
  const csrf = /name="csrf" value="([^"]+)"/.exec(page)[1];
  const post = (headers, body) =>
    fetch(origin + '/app/logout', {
      method: 'POST',
      headers: {
        Cookie: sessionCookie,
        'Content-Type': 'application/x-www-form-urlencoded',
        ...headers,
      },
      body: body ?? `csrf=${csrf}`,
      redirect: 'manual',
    });
  const live = () => fetch(origin + '/app/api/snapshot', { headers: { Cookie: sessionCookie } });
  const nullOrigin = await post({ Origin: 'null' });
  assert.equal(nullOrigin.status, 403);
  assert.equal((await live()).status, 200);
  const sibling = origin.includes('127.0.0.1')
    ? origin.replace('127.0.0.1', 'localhost')
    : origin.replace('localhost', '127.0.0.1');
  const siblingOrigin = await post({ Origin: sibling });
  assert.equal(siblingOrigin.status, 403);
  assert.equal((await live()).status, 200);
  const missingOrigin = await post({});
  assert.equal(missingOrigin.status, 302);
  assert.equal((await live()).status, 401);
});

test('connect UI can be disabled and unauthenticated snapshots stay closed', async (t) => {
  const gateway = createGateway({
    deviceId: 'connect-off',
    cwd: os.tmpdir(),
    connectUi: false,
  });
  const address = await gateway.listen();
  t.after(() => gateway.close());
  const origin = `http://${address.host}:${address.port}`;
  assert.equal((await fetch(origin + '/')).status, 404);
  assert.equal((await fetch(origin + '/connect')).status, 404);
  const opened = await listen(t);
  assert.equal((await fetch(opened.origin + '/app/api/snapshot')).status, 401);
  assert.equal((await fetch(opened.origin + '/app/api/snapshot', { method: 'POST' })).status, 404);
});

test('operator token exchange supports configured cross-origin HTTPS and rejects unsafe URLs', () => {
  assert.doesNotThrow(() =>
    createGateway({
      deviceId: 'connect-token-origin',
      cwd: os.tmpdir(),
      oauth: oauth(async () => Response.json(active())),
      webTokenEndpoint: 'https://tokens.example/oauth/token',
    })
  );
  for (const webTokenEndpoint of [
    'http://tokens.example/oauth/token',
    'https://user:pass@tokens.example/oauth/token',
    'https://tokens.example/oauth/token?tenant=commander',
    'https://tokens.example/oauth/token#fragment',
  ]) {
    assert.throws(
      () =>
        createGateway({
          deviceId: 'connect-token-invalid',
          cwd: os.tmpdir(),
          oauth: oauth(async () => Response.json(active())),
          webTokenEndpoint,
        }),
      /token endpoint must be HTTPS without credentials, query or fragment/
    );
  }
});

test('operator token exchange rejects oversized provider responses before authentication', async (t) => {
  let introspections = 0;
  const { origin } = await listen(t, {
    fetchImpl: async (url) => {
      if (String(url) === `${ISSUER}/oauth/token`) {
        return Response.json({ access_token: ACCESS, padding: 'x'.repeat(16 * 1024) });
      }
      introspections++;
      return Response.json(active());
    },
  });
  const login = await fetch(`${origin}/app/login`, { redirect: 'manual' });
  const authorize = new URL(login.headers.get('location'));
  const callback = await fetch(
    `${origin}/app/callback?code=test-code&state=${authorize.searchParams.get('state')}&iss=${encodeURIComponent(ISSUER)}`,
    { redirect: 'manual', headers: { Cookie: cookie(login) } }
  );
  assert.equal(callback.status, 503);
  assert.equal(callback.headers.get('set-cookie'), null);
  assert.equal(introspections, 0);
  assert.doesNotMatch(await callback.text(), new RegExp(ACCESS));
});

test('publicAuditEvent never copies raw stdout into the operator snapshot', () => {
  assert.deepEqual(
    publicAuditEvent({
      audit_id: 'aud_1',
      ts: 't',
      type: 'job.result',
      redacted_summary: `token=${ACCESS}`,
      stdout: ACCESS,
    }),
    {
      audit_id: 'aud_1',
      ts: 't',
      type: 'job.result',
      action: null,
      status: null,
      device_id: null,
      session_id: null,
      principal: null,
      redacted_summary: '[REDACTED_ASSIGNMENT]',
    }
  );
});
