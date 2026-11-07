import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import os from 'node:os';
import test from 'node:test';
import { createGateway } from '../../packages/gateway/src/server.mjs';

const ISSUER = 'https://identity.example';
const RESOURCE = 'https://commander.example/mcp';
const CLIENT = 'https://commander.example/oauth/client.json';
const ACCESS = 'browser-access-test-only';
const REFRESH = 'browser-refresh-test-only';

const claims = (extra = {}) => ({
  active: true, sub: 'operator', plane: 'internal', scope: 'commander:read',
  aud: RESOURCE, exp: Math.floor(Date.now() / 1000) + 300, ...extra,
});
const firstCookie = (response) => response.headers.getSetCookie()[0]?.split(';')[0];

async function fixture(t, options = {}) {
  const exchanges = [];
  const fetchImpl = options.fetchImpl ?? (async (url, init) => {
    if (String(url) === `${ISSUER}/oauth/token`) {
      exchanges.push(new URLSearchParams(init.body));
      return Response.json({ access_token: ACCESS, refresh_token: REFRESH, token_type: 'Bearer' });
    }
    return Response.json(claims());
  });
  const gateway = createGateway({
    deviceId: 'auth-test-device', cwd: os.tmpdir(), webClientId: CLIENT,
    webAccountUrl: `${ISSUER}/account`, webConnectionsUrl: `${ISSUER}/connections`,
    oauth: {
      resource: RESOURCE, authorizationServer: ISSUER, introspectionUrl: `${ISSUER}/v1/introspect`,
      serviceToken: crypto.randomBytes(32).toString('base64url'), plane: 'internal', fetchImpl,
    },
    ...options,
  });
  const address = await gateway.listen();
  t.after(() => gateway.close());
  const origin = `http://${address.host}:${address.port}`;
  async function begin() {
    const response = await fetch(`${origin}/app/login`, { redirect: 'manual' });
    const authorization = new URL(response.headers.get('location'));
    const callback = new URL(`${origin}/app/callback`);
    callback.search = new URLSearchParams({ code: 'test-code', state: authorization.searchParams.get('state'), iss: ISSUER });
    return { response, authorization, callback, cookie: firstCookie(response) };
  }
  async function complete(login, headers = { Cookie: login.cookie }) {
    return fetch(login.callback, { redirect: 'manual', headers });
  }
  return { origin, begin, complete, exchanges };
}

test('MCP OAuth configuration alone does not claim that the browser client has been admitted', async (t) => {
  const { origin } = await fixture(t, { webClientId: null });
  const login = await fetch(`${origin}/app/login`, { redirect: 'manual' });
  assert.equal(login.status, 503);
  assert.match(await login.text(), /Webaanmelding nog niet ingesteld/);
  assert.equal((await fetch(`${origin}/app/api/session`)).status, 503);
  const metadata = await (await fetch(`${origin}/.well-known/oauth-protected-resource/mcp`)).json();
  assert.equal(metadata.resource, RESOURCE);
  assert.equal((await fetch(`${origin}/connect`)).status, 200);
});

test('login transaction is bound to its browser, uses registered client and cannot be replayed', async (t) => {
  const f = await fixture(t);
  const login = await f.begin();
  assert.match(login.response.headers.get('set-cookie'), /HttpOnly; SameSite=Lax/);
  assert.equal(login.authorization.searchParams.get('client_id'), CLIENT);
  assert.equal((await f.complete(login, {})).status, 400);
  const otherBrowser = await f.begin();
  assert.equal((await f.complete(login, { Cookie: otherBrowser.cookie })).status, 400);
  assert.equal(f.exchanges.length, 0);
  const response = await f.complete(login);
  assert.equal(response.status, 302);
  assert.match(response.headers.getSetCookie()[1], /commander-web-login=;.*Max-Age=0/);
  const verifier = f.exchanges[0].get('code_verifier');
  assert.equal(crypto.createHash('sha256').update(verifier).digest('base64url'), login.authorization.searchParams.get('code_challenge'));
  assert.equal(f.exchanges[0].get('client_id'), CLIENT);
  assert.equal(f.exchanges[0].get('resource'), RESOURCE);
  assert.equal((await f.complete(login)).status, 400);
  assert.equal(f.exchanges.length, 1);
});

for (const mode of ['missing issuer', 'foreign issuer', 'duplicate issuer', 'duplicate code', 'duplicate state']) {
  test(`callback rejects ${mode} before token exchange`, async (t) => {
    const f = await fixture(t);
    const login = await f.begin();
    const query = login.callback.searchParams;
    if (mode === 'missing issuer') query.delete('iss');
    if (mode === 'foreign issuer') query.set('iss', 'https://attacker.example');
    if (mode === 'duplicate issuer') query.append('iss', ISSUER);
    if (mode === 'duplicate code') query.append('code', 'second');
    if (mode === 'duplicate state') query.append('state', query.get('state'));
    assert.equal((await f.complete(login)).status, 400);
    assert.equal(f.exchanges.length, 0);
  });
}

test('provider cancellation never echoes provider-controlled error text', async (t) => {
  const f = await fixture(t);
  const login = await f.begin();
  login.callback.searchParams.delete('code');
  login.callback.searchParams.set('error', 'access_denied');
  login.callback.searchParams.set('error_description', '<script>secret-provider-diagnostic</script>');
  const response = await f.complete(login);
  assert.equal(response.status, 400);
  assert.doesNotMatch(await response.text(), /secret-provider-diagnostic/);
  assert.equal(f.exchanges.length, 0);
});

test('callback issuer comparison preserves the configured identifier exactly', async (t) => {
  const f = await fixture(t, { oauthAuthorizationServer: `${ISSUER}/` });
  const wrong = await f.begin();
  assert.equal((await f.complete(wrong)).status, 400);
  const correct = await f.begin();
  correct.callback.searchParams.set('iss', `${ISSUER}/`);
  assert.equal((await f.complete(correct)).status, 302);
});

test('session endpoint exposes only safe verified account details', async (t) => {
  const f = await fixture(t);
  const response = await f.complete(await f.begin());
  const session = await fetch(`${f.origin}/app/api/session`, { headers: { Cookie: firstCookie(response) } });
  assert.equal(session.status, 200);
  assert.equal(session.headers.get('cache-control'), 'no-store');
  const data = await session.json();
  assert.deepEqual(Object.keys(data).sort(), ['subject', 'issuer', 'resource', 'scopes', 'expiresAt', 'accountUrl', 'connectionsUrl', 'clientId'].sort());
  assert.equal(data.subject, 'operator');
  assert.equal(data.issuer, ISSUER);
  assert.equal(data.clientId, CLIENT);
  assert.equal(data.accountUrl, `${ISSUER}/account`);
  assert.equal(data.connectionsUrl, `${ISSUER}/connections`);
  assert.ok(Date.parse(data.expiresAt) <= Date.now() + 301_000);
  assert.doesNotMatch(JSON.stringify(data), new RegExp(`${ACCESS}|${REFRESH}`));
});

test('a stale page cannot read a newer session, even when the subject is unchanged', async (t) => {
  const f = await fixture(t);
  const first = await f.complete(await f.begin());
  const oldCookie = firstCookie(first);
  const oldPage = await (await fetch(`${f.origin}/app`, { headers: { Cookie: oldCookie } })).text();
  const oldBinding = oldPage.match(/name="csrf" value="([^"]+)"/)[1];
  const login = await f.begin();
  const second = await f.complete(login, { Cookie: `${login.cookie}; ${oldCookie}` });
  const newCookie = firstCookie(second);
  const newPage = await (await fetch(`${f.origin}/app`, { headers: { Cookie: newCookie } })).text();
  const newBinding = newPage.match(/name="csrf" value="([^"]+)"/)[1];
  assert.notEqual(oldBinding, newBinding);
  for (const path of ['/app/api/snapshot', '/app/api/session']) {
    for (const binding of [oldBinding, `${newBinding}, ${newBinding}`]) {
      const rejected = await fetch(f.origin + path, { headers: { Cookie: newCookie, 'X-Commander-Session': binding } });
      assert.equal(rejected.status, 401);
      assert.deepEqual(await rejected.json(), { error: 'session_changed' });
      assert.equal(rejected.headers.has('set-cookie'), false);
    }
    assert.equal((await fetch(f.origin + path, { headers: { Cookie: newCookie, 'X-Commander-Session': newBinding } })).status, 200);
  }
  assert.equal((await fetch(`${f.origin}/app/api/session`, { headers: { Cookie: oldCookie } })).status, 401);
});

test('concurrent browser reads share one refresh and rotate tokens only on the server', async (t) => {
  let refreshCount = 0;
  let releaseRefresh;
  const refreshed = new Promise((resolve) => { releaseRefresh = resolve; });
  const f = await fixture(t, {
    fetchImpl: async (url, init) => {
      if (String(url) === `${ISSUER}/oauth/token`) {
        const body = new URLSearchParams(init.body);
        if (body.get('grant_type') === 'authorization_code') {
          return Response.json({ access_token: ACCESS, refresh_token: REFRESH, token_type: 'Bearer' });
        }
        refreshCount++;
        assert.equal(body.get('refresh_token'), REFRESH);
        assert.equal(body.get('client_id'), CLIENT);
        assert.equal(body.get('resource'), RESOURCE);
        assert.equal(body.has('redirect_uri'), false);
        await refreshed;
        return Response.json({ access_token: 'access-rotated', refresh_token: 'refresh-rotated', token_type: 'Bearer' });
      }
      const token = JSON.parse(init.body).token;
      return Response.json(claims({ exp: Math.floor(Date.now() / 1000) + (token === ACCESS ? 10 : 300) }));
    },
  });
  const callback = await f.complete(await f.begin());
  const headers = { Cookie: firstCookie(callback) };
  const requests = ['/app/api/session', '/app/api/snapshot', '/app/api/session'].map((path) => fetch(f.origin + path, { headers }));
  // Yield until the refresh has actually started; no expiry sleeps are needed.
  for (let i = 0; i < 100 && refreshCount === 0; i++) await new Promise((resolve) => setImmediate(resolve));
  releaseRefresh();
  const responses = await Promise.all(requests);
  assert.ok(responses.every((response) => response.status === 200));
  assert.equal(refreshCount, 1);
  for (const response of responses) assert.doesNotMatch(await response.text(), /access-rotated|refresh-rotated|browser-refresh/);
});

test('revoked refresh fails closed and permanently invalidates the browser session', async (t) => {
  const f = await fixture(t, {
    fetchImpl: async (url, init) => {
      if (String(url) === `${ISSUER}/oauth/token`) {
        return new URLSearchParams(init.body).get('grant_type') === 'authorization_code'
          ? Response.json({ access_token: ACCESS, refresh_token: REFRESH })
          : Response.json({ error: 'invalid_grant' }, { status: 400 });
      }
      return Response.json(claims({ exp: Math.floor(Date.now() / 1000) + 10 }));
    },
  });
  const callback = await f.complete(await f.begin());
  const headers = { Cookie: firstCookie(callback) };
  assert.equal((await fetch(`${f.origin}/app/api/session`, { headers })).status, 401);
  assert.equal((await fetch(`${f.origin}/app/api/snapshot`, { headers })).status, 401);
});

test('identity service outage denies data but preserves a valid session for recovery', async (t) => {
  let unavailable = false;
  const f = await fixture(t, {
    fetchImpl: async (url) => String(url) === `${ISSUER}/oauth/token`
      ? Response.json({ access_token: ACCESS })
      : unavailable ? Response.json({ error: 'unavailable' }, { status: 503 }) : Response.json(claims()),
  });
  const callback = await f.complete(await f.begin());
  const headers = { Cookie: firstCookie(callback) };
  unavailable = true;
  const denied = await fetch(`${f.origin}/app/api/snapshot`, { headers });
  assert.equal(denied.status, 503);
  assert.deepEqual(await denied.json(), { error: 'authentication_unavailable' });
  unavailable = false;
  assert.equal((await fetch(`${f.origin}/app/api/session`, { headers })).status, 200);
});

test('failed refresh responses are not replayed even when the provider reports 503', async (t) => {
  let refreshes = 0;
  const f = await fixture(t, {
    fetchImpl: async (url, init) => {
      if (String(url) === `${ISSUER}/oauth/token`) {
        if (new URLSearchParams(init.body).get('grant_type') === 'authorization_code') {
          return Response.json({ access_token: ACCESS, refresh_token: REFRESH });
        }
        refreshes++;
        return Response.json({ error: 'temporarily_unavailable' }, { status: 503 });
      }
      return Response.json(claims({ exp: Math.floor(Date.now() / 1000) + 10 }));
    },
  });
  const callback = await f.complete(await f.begin());
  const headers = { Cookie: firstCookie(callback) };
  assert.equal((await fetch(`${f.origin}/app/api/session`, { headers })).status, 401);
  assert.equal((await fetch(`${f.origin}/app/api/session`, { headers })).status, 401);
  assert.equal(refreshes, 1);
});

test('operator identity links reject foreign origins, credentials and active URL schemes', () => {
  for (const webAccountUrl of ['https://attacker.example/account', 'javascript:alert(1)', `${ISSUER}/account?token=secret`, 'https://user:pass@identity.example/account']) {
    assert.throws(() => createGateway({
      deviceId: 'invalid-link', cwd: os.tmpdir(),
      oauthAuthorizationServer: ISSUER, webAccountUrl,
    }), /same-issuer HTTPS URL/);
  }
});
