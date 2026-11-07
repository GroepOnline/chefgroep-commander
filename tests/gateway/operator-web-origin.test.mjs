import assert from 'node:assert/strict';
import test from 'node:test';
import { createOperatorWeb } from '../../packages/gateway/src/web-app.mjs';

const ISSUER = 'https://identity.example';
const RESOURCE = 'https://commander.example/mcp';
const PUBLIC_ORIGIN = 'https://commander.example';

function firstCookie(response) {
  const value = response.headers['Set-Cookie'];
  return (Array.isArray(value) ? value[0] : value)?.split(';')[0];
}

function fixture({ appDomain = null } = {}) {
  const calls = { exchange: 0, authenticate: 0, snapshot: 0 };
  const app = createOperatorWeb({
    appDomain,
    authorizationServer: ISSUER,
    resource: RESOURCE,
    clientId: 'operator-test-client',
    oauth: {
      async authenticate() {
        calls.authenticate++;
        return {
          kind: 'oauth',
          sub: 'operator',
          plane: 'internal',
          scopes: ['commander:read'],
          expiresAt: Date.now() + 300_000,
        };
      },
    },
    async fetchImpl(url) {
      assert.equal(url, `${ISSUER}/oauth/token`);
      calls.exchange++;
      return Response.json({ access_token: 'fixture-only-access-token' });
    },
  });
  async function request(
    path,
    {
      host = '127.0.0.1:19001',
      bindHost = '127.0.0.1',
      peerAddress = '127.0.0.1',
      encrypted = false,
      method = 'GET',
      cookie,
      headers = {},
      body = '',
    } = {}
  ) {
    let status, responseHeaders, responseBody;
    const handled = await app.handle(
      {
        method,
        headers: { host, ...(cookie ? { cookie } : {}), ...headers },
        socket: { encrypted, remoteAddress: peerAddress },
      },
      {
        writeHead(value, fields) {
          status = value;
          responseHeaders = fields;
        },
        end(value) {
          responseBody = value;
        },
      },
      new URL(path, 'http://127.0.0.1'),
      {
        host: bindHost,
        readBody: async () => body,
        snapshot() {
          calls.snapshot++;
          return { private_snapshot: 'fixture-only' };
        },
      }
    );
    return { handled, status, headers: responseHeaders, body: responseBody };
  }
  async function begin(options = {}) {
    const response = await request('/app/login', options);
    assert.equal(response.status, 302);
    const authorize = new URL(response.headers.Location);
    const callback = new URL(authorize.searchParams.get('redirect_uri'));
    callback.search = new URLSearchParams({
      code: 'fixture-only-code',
      state: authorize.searchParams.get('state'),
      iss: ISSUER,
    });
    return { response, path: callback.pathname + callback.search, cookie: firstCookie(response) };
  }
  async function login(options = {}) {
    const pending = await begin(options);
    const callback = await request(pending.path, { ...options, cookie: pending.cookie });
    assert.equal(callback.status, 302);
    return { pending, callback, cookie: firstCookie(callback) };
  }
  return { request, begin, login, calls };
}

test('browser sessions allow actual loopback development on localhost, IPv4 and IPv6', async () => {
  for (const options of [
    { host: 'localhost:19001', bindHost: 'localhost', peerAddress: '::1' },
    { host: '127.0.0.1:19001', bindHost: '127.0.0.1', peerAddress: '127.0.0.1' },
    { host: '[::1]:19001', bindHost: '::1', peerAddress: '::1' },
    { host: '127.0.0.1:19001', bindHost: '127.0.0.1', peerAddress: '::ffff:127.0.0.1' },
  ]) {
    const f = fixture();
    const session = await f.login(options);
    for (const response of [session.pending.response, session.callback]) {
      const value = response.headers['Set-Cookie'];
      for (const cookie of Array.isArray(value) ? value : [value]) {
        assert.match(cookie, /; HttpOnly; SameSite=Lax/);
        assert.doesNotMatch(cookie, /; Secure(?:;|$)/);
      }
    }
    assert.equal(
      (await f.request('/app/api/snapshot', { ...options, cookie: session.cookie })).status,
      200
    );
    assert.equal(f.calls.exchange, 1);
    assert.equal(f.calls.snapshot, 1);
  }
});

test('nonloopback and spoofed loopback browser routes deny before session side effects', async () => {
  for (const options of [
    { host: '100.64.0.5:19001', bindHost: '100.64.0.5', peerAddress: '100.64.0.10' },
    { host: 'localhost:19001', bindHost: '100.64.0.5', peerAddress: '100.64.0.10' },
    { host: '127.0.0.1:19001', bindHost: '100.64.0.5', peerAddress: '100.64.0.10' },
    { host: '[::1]:19001', bindHost: '100.64.0.5', peerAddress: '100.64.0.10' },
    { host: '127.0.0.1:19001', bindHost: '127.0.0.1', peerAddress: '100.64.0.10' },
    { host: 'commander.example', headers: { 'x-forwarded-proto': 'https' } },
    { host: 'commander.example', encrypted: true },
  ]) {
    const f = fixture();
    const session = await f.login();
    const page = await f.request('/app', { cookie: session.cookie });
    const csrf = /name="csrf" value="([^"]+)"/.exec(page.body)?.[1];
    assert.ok(csrf);
    const before = { ...f.calls };
    for (const [path, method] of [
      ['/app/login', 'GET'],
      ['/app/callback', 'GET'],
      ['/app/logout', 'POST'],
      ['/app', 'GET'],
      ['/app/api/session', 'GET'],
      ['/app/api/snapshot', 'GET'],
    ]) {
      const response = await f.request(path, {
        ...options,
        cookie: session.cookie,
        method,
        headers: {
          ...options.headers,
          origin: `http://${options.host}`,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: new URLSearchParams({ csrf }).toString(),
      });
      assert.equal(
        response.status,
        421,
        `${options.host} via ${options.bindHost ?? '127.0.0.1'}: ${path}`
      );
      assert.equal(response.headers['Cache-Control'], 'no-store');
      assert.equal(response.headers['Set-Cookie'], undefined);
      assert.doesNotMatch(response.body, /fixture-only|private_snapshot/);
    }
    assert.deepEqual(
      f.calls,
      before,
      'denied routes never exchange, authenticate or read private data'
    );
    assert.equal(
      (await f.request('/app/api/snapshot', { cookie: session.cookie })).status,
      200,
      'denied logout keeps the valid session'
    );
    assert.equal((await f.request('/', options)).status, 200, 'public page remains available');
    assert.equal(
      (await f.request('/mcp', options)).handled,
      false,
      'MCP transport remains owned by the gateway'
    );
  }
});

test('a denied browser origin cannot consume a valid pending login', async () => {
  const f = fixture();
  const pending = await f.begin();
  const denied = await f.request(pending.path, {
    host: '127.0.0.1:19001',
    bindHost: '100.64.0.5',
    peerAddress: '100.64.0.10',
    cookie: pending.cookie,
  });
  assert.equal(denied.status, 421);
  assert.deepEqual(f.calls, { exchange: 0, authenticate: 0, snapshot: 0 });
  const admitted = await f.request(pending.path, { cookie: pending.cookie });
  assert.equal(admitted.status, 302);
  assert.equal(f.calls.exchange, 1);
});

test('configured HTTPS browser origin retains Secure host cookies behind a loopback proxy', async () => {
  const f = fixture({ appDomain: PUBLIC_ORIGIN });
  const trusted = { host: 'COMMANDER.example:443', headers: { 'x-forwarded-proto': 'http' } };
  const session = await f.login(trusted);
  for (const response of [session.pending.response, session.callback]) {
    const value = response.headers['Set-Cookie'];
    for (const cookie of Array.isArray(value) ? value : [value]) {
      assert.match(cookie, /^__Host-commander-web(?:-login)?=/);
      assert.match(cookie, /; Path=\/; HttpOnly; SameSite=Lax; Secure;/);
      assert.doesNotMatch(cookie, /; Domain=/);
    }
  }
  const before = { ...f.calls };
  for (const host of ['foreign.example', '127.0.0.1:19001', '100.64.0.5:19001']) {
    for (const [path, method] of [
      ['/app/login', 'GET'],
      ['/app/callback', 'GET'],
      ['/app/logout', 'POST'],
      ['/app', 'GET'],
      ['/app/api/session', 'GET'],
      ['/app/api/snapshot', 'GET'],
    ]) {
      const response = await f.request(path, {
        host,
        method,
        cookie: session.cookie,
        headers: { 'x-forwarded-proto': 'https' },
      });
      assert.equal(response.status, 421, `${host}: ${path}`);
      assert.equal(response.headers['Set-Cookie'], undefined);
    }
  }
  assert.deepEqual(f.calls, before);
  assert.equal(
    (await f.request('/app/api/snapshot', { ...trusted, cookie: session.cookie })).status,
    200
  );
});
