import assert from 'node:assert/strict';
import test from 'node:test';
import { createOperatorWeb } from '../../packages/gateway/src/web-app.mjs';
import { GatewayAuthenticationError } from '../../packages/gateway/src/oauth.mjs';

const ISSUER = 'https://identity.example';
const RESOURCE = 'https://commander.example/mcp';
const CLIENT = 'https://commander.example/oauth/client.json';
const ORIGIN = 'http://127.0.0.1:19001';
const ACCESS = 'fixture-access-before-rotation';
const REFRESH = 'fixture-refresh-before-rotation';
const ROTATED_ACCESS = 'fixture-access-after-rotation';
const ROTATED_REFRESH = 'fixture-refresh-after-rotation';

function identity(expiresAt) {
  return {
    kind: 'oauth',
    sub: 'operator',
    plane: 'internal',
    scopes: ['commander:read'],
    expiresAt,
  };
}

function deferred() {
  let resolve;
  const promise = new Promise((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}

function cookie(headers, name) {
  const values = headers['Set-Cookie'];
  return (Array.isArray(values) ? values : [values])
    .find((value) => value?.startsWith(`${name}=`))
    ?.split(';')[0];
}

function fixture({ authenticate, exchange, now }) {
  const app = createOperatorWeb({
    oauth: { authenticate },
    authorizationServer: ISSUER,
    resource: RESOURCE,
    clientId: CLIENT,
    now,
    fetchImpl: exchange,
  });
  let snapshots = 0;
  async function request(
    path,
    { method = 'GET', cookie: sessionCookie, headers = {}, body = '' } = {}
  ) {
    let status, responseHeaders, responseBody;
    const handled = await app.handle(
      {
        method,
        headers: {
          host: new URL(ORIGIN).host,
          ...(sessionCookie ? { cookie: sessionCookie } : {}),
          ...headers,
        },
        socket: {},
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
      new URL(path, ORIGIN),
      {
        host: '127.0.0.1',
        readBody: async () => body,
        snapshot() {
          snapshots++;
          return { private_snapshot: true };
        },
      }
    );
    assert.equal(handled, true);
    return { status, headers: responseHeaders, body: responseBody };
  }
  async function login(existingCookie = null) {
    const begin = await request('/app/login', { cookie: existingCookie });
    assert.equal(begin.status, 302);
    const state = new URL(begin.headers.Location).searchParams.get('state');
    const complete = await request(
      `/app/callback?${new URLSearchParams({ state, iss: ISSUER, code: 'fixture-code' })}`,
      {
        cookie: [cookie(begin.headers, 'commander-web-login'), existingCookie]
          .filter(Boolean)
          .join('; '),
      }
    );
    assert.equal(complete.status, 302);
    return cookie(complete.headers, 'commander-web');
  }
  return { request, login, snapshotCount: () => snapshots };
}

test('a rotated token response survives temporary introspection failure without replaying the consumed refresh token', async () => {
  const clock = Date.now();
  let unavailable = true;
  const refreshes = [];
  const f = fixture({
    now: () => clock,
    authenticate: async (header) => {
      if (header === `Bearer ${ACCESS}`) return identity(clock + 10_000);
      assert.equal(header, `Bearer ${ROTATED_ACCESS}`);
      if (unavailable) throw new GatewayAuthenticationError('temporarily unavailable', 503);
      return identity(clock + 300_000);
    },
    exchange: async (_url, init) => {
      const params = new URLSearchParams(init.body);
      if (params.get('grant_type') === 'authorization_code') {
        return Response.json({ access_token: ACCESS, refresh_token: REFRESH });
      }
      refreshes.push(params.get('refresh_token'));
      if (refreshes.length > 1) return Response.json({ error: 'invalid_grant' }, { status: 400 });
      return Response.json({ access_token: ROTATED_ACCESS, refresh_token: ROTATED_REFRESH });
    },
  });
  const sessionCookie = await f.login();
  const denied = await f.request('/app/api/snapshot', { cookie: sessionCookie });
  assert.equal(denied.status, 503);
  assert.equal(f.snapshotCount(), 0, 'an unvalidated candidate never releases private data');
  unavailable = false;
  const recovered = await f.request('/app/api/session', { cookie: sessionCookie });
  assert.equal(recovered.status, 200);
  assert.equal(JSON.parse(recovered.body).subject, 'operator');
  assert.deepEqual(refreshes, [REFRESH]);
  assert.doesNotMatch(recovered.body, /fixture-access|fixture-refresh/);
});

test('an older access-token validation cannot invalidate a concurrently refreshed browser session', async () => {
  let clock = Date.now();
  const oldExpiry = clock + 31_000;
  const began = deferred();
  const release = deferred();
  let oldCalls = 0;
  let refreshCount = 0;
  let rotated = false;
  const f = fixture({
    now: () => clock,
    authenticate: async (header) => {
      if (header === `Bearer ${ACCESS}`) {
        if (++oldCalls === 1) return identity(oldExpiry);
        began.resolve();
        await release.promise;
        // Model an issuer that invalidates the old access token on rotation.
        if (rotated) throw new GatewayAuthenticationError('old access token was rotated');
        return identity(oldExpiry);
      }
      assert.equal(header, `Bearer ${ROTATED_ACCESS}`);
      return identity(clock + 300_000);
    },
    exchange: async (_url, init) => {
      const refreshing = new URLSearchParams(init.body).get('grant_type') === 'refresh_token';
      if (refreshing) {
        refreshCount++;
        rotated = true;
      }
      return Response.json({
        access_token: refreshing ? ROTATED_ACCESS : ACCESS,
        refresh_token: refreshing ? ROTATED_REFRESH : REFRESH,
      });
    },
  });
  const sessionCookie = await f.login();
  const oldRequest = f.request('/app/api/session', { cookie: sessionCookie });
  await began.promise;
  clock += 2000;
  const concurrent = f.request('/app/api/session', { cookie: sessionCookie });
  // Flush runnable promises before releasing the older validation; no real
  // token-expiry sleeps or network scheduling assumptions are required.
  await new Promise((resolve) => setImmediate(resolve));
  release.resolve();
  const completed = await Promise.all([oldRequest, concurrent]);
  assert.deepEqual(
    completed.map((response) => response.status),
    [200, 200]
  );
  const next = await f.request('/app/api/session', { cookie: sessionCookie });
  assert.equal(next.status, 200);
  assert.equal(refreshCount, 1);
  assert.equal(Date.parse(JSON.parse(next.body).expiresAt), clock + 300_000);
});

test('logout during refresh cannot resurrect the session or return a private snapshot', async () => {
  let clock = Date.now();
  const oldExpiry = clock + 60_000;
  const began = deferred();
  const release = deferred();
  let refreshCount = 0;
  const f = fixture({
    now: () => clock,
    authenticate: async (header) =>
      identity(header === `Bearer ${ACCESS}` ? oldExpiry : clock + 300_000),
    exchange: async (_url, init) => {
      if (new URLSearchParams(init.body).get('grant_type') === 'authorization_code') {
        return Response.json({ access_token: ACCESS, refresh_token: REFRESH });
      }
      refreshCount++;
      began.resolve();
      await release.promise;
      return Response.json({ access_token: ROTATED_ACCESS, refresh_token: ROTATED_REFRESH });
    },
  });
  const sessionCookie = await f.login();
  const page = await f.request('/app', { cookie: sessionCookie });
  assert.equal(page.status, 200);
  const csrf = /name="csrf" value="([^"]+)"/.exec(page.body)?.[1];
  assert.ok(csrf);
  clock += 40_000;
  const refreshing = f.request('/app/api/snapshot', { cookie: sessionCookie });
  await began.promise;
  const logout = await f.request('/app/logout', {
    method: 'POST',
    cookie: sessionCookie,
    headers: { origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ csrf }).toString(),
  });
  assert.equal(logout.status, 302);
  assert.match(logout.headers['Set-Cookie'], /Max-Age=0/);
  release.resolve();
  const denied = await refreshing;
  assert.equal(denied.status, 401);
  assert.equal(f.snapshotCount(), 0);
  assert.equal((await f.request('/app/api/session', { cookie: sessionCookie })).status, 401);
  assert.equal(refreshCount, 1);
  assert.doesNotMatch(denied.body, /fixture-access|fixture-refresh/);
});

test('a late unauthorized read cannot clear a newer login cookie from another tab', async () => {
  const clock = Date.now();
  const began = deferred();
  const release = deferred();
  let validations = 0;
  const f = fixture({
    now: () => clock,
    authenticate: async () => {
      if (++validations === 2) {
        began.resolve();
        await release.promise;
      }
      return identity(clock + 300_000);
    },
    exchange: async () => Response.json({ access_token: ACCESS, refresh_token: REFRESH }),
  });
  const oldCookie = await f.login();
  const oldRead = f.request('/app/api/snapshot', { cookie: oldCookie });
  await began.promise;
  const newCookie = await f.login(oldCookie);
  assert.notEqual(newCookie, oldCookie);
  release.resolve();
  const denied = await oldRead;
  assert.equal(denied.status, 401);
  assert.equal(
    denied.headers['Set-Cookie'],
    undefined,
    'a late response must not erase the replacement login'
  );
  assert.equal(f.snapshotCount(), 0, 'the invalidated request cannot release private data');
  assert.equal((await f.request('/app/api/session', { cookie: newCookie })).status, 200);
  assert.equal((await f.request('/app/api/session', { cookie: oldCookie })).status, 401);
});

for (const pending of ['access validation', 'refresh exchange']) {
  test(`the absolute session deadline is enforced after a pending ${pending}`, async () => {
    let clock = Date.now();
    const deadline = clock + 12 * 60 * 60 * 1000;
    const began = deferred();
    const release = deferred();
    let validations = 0;
    const f = fixture({
      now: () => clock,
      authenticate: async () => {
        if (++validations === 2 && pending === 'access validation') {
          began.resolve();
          await release.promise;
        }
        return identity(pending === 'refresh exchange' ? deadline + 1000 : deadline + 300_000);
      },
      exchange: async (_url, init) => {
        if (new URLSearchParams(init.body).get('grant_type') === 'refresh_token') {
          began.resolve();
          await release.promise;
          return Response.json({ access_token: ROTATED_ACCESS, refresh_token: ROTATED_REFRESH });
        }
        return Response.json({ access_token: ACCESS, refresh_token: REFRESH });
      },
    });
    const sessionCookie = await f.login();
    clock = deadline - 1;
    const reading = f.request('/app/api/snapshot', { cookie: sessionCookie });
    await began.promise;
    clock = deadline;
    release.resolve();
    const expired = await reading;
    assert.equal(
      expired.status,
      401,
      'an in-flight transaction must not extend the absolute session lifetime'
    );
    assert.equal(expired.headers['Set-Cookie'], undefined);
    assert.equal(f.snapshotCount(), 0);
    assert.equal((await f.request('/app/api/session', { cookie: sessionCookie })).status, 401);
    if (pending === 'refresh exchange')
      assert.equal(validations, 1, 'expired sessions do not introspect rotated tokens');
  });
}

test('a delayed logout body cannot clear a newer login cookie from another tab', async () => {
  const clock = Date.now();
  const body = deferred();
  const f = fixture({
    now: () => clock,
    authenticate: async () => identity(clock + 300_000),
    exchange: async () => Response.json({ access_token: ACCESS, refresh_token: REFRESH }),
  });
  const oldCookie = await f.login();
  const page = await f.request('/app', { cookie: oldCookie });
  assert.equal(page.status, 200);
  const csrf = /name="csrf" value="([^"]+)"/.exec(page.body)?.[1];
  assert.ok(csrf);
  const oldLogout = f.request('/app/logout', {
    method: 'POST',
    cookie: oldCookie,
    headers: { origin: ORIGIN, 'content-type': 'application/x-www-form-urlencoded' },
    body: body.promise,
  });
  const newCookie = await f.login(oldCookie);
  assert.notEqual(newCookie, oldCookie);
  body.resolve(new URLSearchParams({ csrf }).toString());
  const denied = await oldLogout;
  assert.equal(denied.status, 403);
  assert.equal(
    denied.headers['Set-Cookie'],
    undefined,
    'a stale logout must not erase the replacement login'
  );
  assert.equal((await f.request('/app/api/session', { cookie: newCookie })).status, 200);
  assert.equal((await f.request('/app/api/session', { cookie: oldCookie })).status, 401);
});

for (const failure of ['transport', 'explicit503']) {
  test(`a refresh failure (${failure}) ends the local session instead of replaying a possibly consumed token`, async () => {
    const clock = Date.now();
    let refreshCount = 0;
    const f = fixture({
      now: () => clock,
      authenticate: async () => identity(clock + 10_000),
      exchange: async (_url, init) => {
        if (new URLSearchParams(init.body).get('grant_type') === 'authorization_code') {
          return Response.json({ access_token: ACCESS, refresh_token: REFRESH });
        }
        refreshCount++;
        // Auth consumes its replay guard before the provider writes the rotated
        // grant. An explicit server failure does not prove the token is reusable.
        if (failure === 'explicit503')
          return Response.json({ error: 'temporarily_unavailable' }, { status: 503 });
        throw new Error('fixture connection lost after possible token consumption');
      },
    });
    const sessionCookie = await f.login();
    const denied = await f.request('/app/api/session', { cookie: sessionCookie });
    assert.equal(denied.status, 401);
    assert.doesNotMatch(denied.body, /fixture|consumption/);
    assert.equal((await f.request('/app/api/session', { cookie: sessionCookie })).status, 401);
    assert.equal(refreshCount, 1);
  });
}
