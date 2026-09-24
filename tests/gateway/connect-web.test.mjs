import assert from 'node:assert/strict';
import os from 'node:os';
import test from 'node:test';
import { createGateway } from '../../packages/gateway/src/server.mjs';
import { publicAuditEvent } from '../../packages/gateway/src/web-app.mjs';

const RESOURCE = 'https://commander.example/mcp';
const ISSUER = 'https://identity.example';
const SERVICE_TOKEN = 'resource-service-credential-0123456789';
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
  const fetchImpl = extra.fetchImpl ?? (async (url, init) => {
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

test('landing and connect pages advertise the resource URL without secrets or inline script', async (t) => {
  const { origin } = await listen(t);
  const home = await fetch(origin + '/');
  assert.equal(home.status, 200);
  const html = await home.text();
  assert.match(html, /lang="nl"/);
  assert.match(html, /Clients koppelen/);
  assert.match(html, new RegExp(RESOURCE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  assert.doesNotMatch(html, new RegExp(SERVICE_TOKEN));
  assert.doesNotMatch(html, /<script[^>]*>[^<]+/);
  assert.match(home.headers.get('content-security-policy'), /script-src 'self'/);
  assert.doesNotMatch(home.headers.get('content-security-policy'), /unsafe-inline/);
  const connect = await fetch(origin + '/connect');
  const body = await connect.text();
  assert.match(body, /Claude/);
  assert.match(body, /ChatGPT/);
  assert.match(body, /Cursor/);
  assert.match(body, /Codex/);
  assert.match(body, /Andere MCP-client/);
  const css = await fetch(origin + '/ui/connect.css');
  assert.equal(css.status, 200);
  assert.match(await css.text(), /#317cff/i);
  const js = await fetch(origin + '/ui/connect.js');
  assert.equal(js.status, 200);
  const client = await fetch(origin + '/oauth/client.json');
  assert.equal(client.status, 200);
  const metadata = await client.json();
  assert.equal(metadata.client_id, `${origin}/oauth/client.json`);
  assert.deepEqual(metadata.redirect_uris, [`${origin}/app/callback`]);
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
  assert.equal(authorize.searchParams.get('client_id'), `${origin}/oauth/client.json`);
  const callback = await fetch(
    `${origin}/app/callback?code=test-code&state=${authorize.searchParams.get('state')}`,
    { redirect: 'manual' },
  );
  assert.equal(callback.status, 302);
  assert.equal(callback.headers.get('location'), '/app');
  const sessionCookie = cookie(callback);
  assert.match(sessionCookie, /^commander-web=/);
  const dashboard = await fetch(origin + '/app', { headers: { Cookie: sessionCookie } });
  assert.equal(dashboard.status, 200);
  const page = await dashboard.text();
  assert.match(page, /operator/);
  assert.doesNotMatch(page, new RegExp(ACCESS));
  assert.doesNotMatch(page, new RegExp(SERVICE_TOKEN));
  const snapshot = await fetch(origin + '/app/api/snapshot', { headers: { Cookie: sessionCookie } });
  assert.equal(snapshot.status, 200);
  const data = await snapshot.json();
  assert.equal(data.health.device_id, 'connect-device');
  assert.equal(data.devices[0].device_id, 'connect-device');
  assert.equal(JSON.stringify(data).includes(ACCESS), false);
  assert.ok(calls.some((item) => item.url === `${ISSUER}/oauth/token` && item.body.includes('code_verifier=')));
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
    `${origin}/app/callback?code=test-code&state=${authorize.searchParams.get('state')}`,
    { redirect: 'manual' },
  );
  const sessionCookie = cookie(callback);
  const snapshot = await fetch(origin + '/app/api/snapshot', { headers: { Cookie: sessionCookie } });
  const data = await snapshot.json();
  assert.deepEqual(data.jobs, [{ job_id: 'job_1', session_id: 'ses_1', device_id: null, state: 'exited' }]);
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
  assert.equal((await fetch(origin + '/app/api/snapshot', { headers: { Cookie: sessionCookie } })).status, 401);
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
    },
  );
});
