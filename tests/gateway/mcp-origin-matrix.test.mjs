import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import test from 'node:test';
import { createGateway } from '../../packages/gateway/src/server.mjs';
import {
  isLoopback,
  mcpBrowserOriginAllowed,
  protectedResourceUrl,
} from '../../packages/gateway/src/mcp-host.mjs';

const INITIALIZE = JSON.stringify({
  jsonrpc: '2.0', id: 1, method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {},
    clientInfo: { name: 'origin-matrix', version: '1' } },
});

/** Exercise the real Node HTTP parser, not mocked ServerResponse headers. */
async function request(url, { method = 'POST', host, origin, token, path = '/mcp' } = {}) {
  const endpoint = new URL(url);
  const headers = {
    Host: host === undefined ? endpoint.host : host,
    Accept: 'application/json, text/event-stream',
    'Content-Type': 'text/plain',
  };
  if (origin !== undefined) headers.Origin = origin;
  if (token !== undefined) headers.Authorization = `Bearer ${token}`;
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: endpoint.hostname, port: endpoint.port, path, method, headers,
    }, (res) => {
      const chunks = [];
      res.on('data', (part) => chunks.push(part));
      res.on('end', () => resolve({
        status: res.statusCode, headers: res.headers,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end(method === 'POST' ? INITIALIZE : undefined);
  });
}

function hostileCases(port) {
  const local = `127.0.0.1:${port}`;
  const remoteOrigins = [
    'https://evil.example', 'http://evil.example',
    'https://evil.example:443', 'http://evil.example:80',
    'https://evil.example:8443', 'https://sub.evil.example',
    'https://chatgpt.com.evil.example', 'https://chat.openai.com.evil.example',
    'http://chatgpt.com', 'http://chat.openai.com',
    'https://chatgpt.com:444', 'https://chat.openai.com:444',
    'https://chatgpt.com.', 'https://chat.openai.com.',
    'https://CHATGPT.COM', 'null', 'file://',
    'data:text/plain,csrf', 'chrome-extension://deadbeef',
    'moz-extension://deadbeef', 'http://127.0.0.1.evil.example',
    'http://localhost.evil.example', 'http://localhost',
    `http://localhost:${port}`, `http://127.0.0.1:${port + 1}`,
    `https://127.0.0.1:${port}`, `http://[::1]:${port}`,
    `https://[::1]:${port}`, `http://user@127.0.0.1:${port}`,
    `http://${local}/path`, `http://${local}/`,
    `http://${local}?x=1`, `http://${local}#frag`,
    `http://0x7f000001:${port}`, `http://2130706433:${port}`,
    `http://0177.0.0.1:${port}`, `http://127.0.0.1.:${port}`,
    `http://${local}//`, 'https://chatgpt.com@evil.example',
    'https://chatgpt.com/#csrf', 'blob:https://chatgpt.com/abc',
    'https://%63hatgpt.com',
  ];
  const hostileHosts = [
    'evil.example', 'evil.example:80', 'chatgpt.com',
    'localhost.evil.example', '127.0.0.1.evil.example',
    '127.0.0.1.', 'localhost.', '0.0.0.0', '[::]',
    '8.8.8.8', '192.168.1.7', '10.0.0.1', '100.64.1.2',
    '[::ffff:127.0.0.1]', '2130706433', '0x7f000001',
    '0177.0.0.1', '127.1', '127.0.1', '127.0.0.2',
    '127.0.0.1:99999', '[fe80::1]', '[2001:db8::1]',
    'user@127.0.0.1',
  ];
  return [
    ...remoteOrigins.map((origin) => ({ name: `origin:${origin}`, origin })),
    ...hostileHosts.map((host) => ({ name: `host:${host}`, host })),
    { name: 'dns-rebind-same-host-origin', host: 'evil.example', origin: 'http://evil.example' },
    { name: 'dns-rebind-https-origin', host: 'evil.example', origin: 'https://evil.example' },
    { name: 'dns-rebind-no-origin-private-ip', host: '10.0.0.1' },
  ];
}

test('frozen 40+ Origin/Host attack matrix denies before MCP session allocation', async () => {
  const gw = createGateway({ deviceId: 'origin-matrix-anon', cwd: os.tmpdir(), host: '127.0.0.1' });
  const { url, port } = await gw.listen();
  try {
    const vectors = hostileCases(port);
    assert.ok(vectors.length >= 40);
    assert.equal(new Set(vectors.map(({ name }) => name)).size, vectors.length);
    const failures = [];
    const methodCounts = { POST: 0, OPTIONS: 0, GET: 0 };
    for (const item of vectors) {
      for (const method of ['POST', 'OPTIONS', 'GET']) {
        const result = await request(url, { ...item, method });
        if (result.status === 403) methodCounts[method]++;
        else failures.push({ name: item.name, method, status: result.status });
        if (gw.sessionCount() !== 0) failures.push({ name: item.name, sessions: gw.sessionCount() });
      }
    }
    const local = `127.0.0.1:${port}`;
    const controls = [
      { name: 'native-no-origin' },
      { name: 'chatgpt', origin: 'https://chatgpt.com' },
      { name: 'legacy-chatgpt', origin: 'https://chat.openai.com' },
      { name: 'loopback-exact', origin: `http://${local}` },
      { name: 'localhost-exact', host: `localhost:${port}`, origin: `http://localhost:${port}` },
      { name: 'ipv6-exact', host: `[::1]:${port}`, origin: `http://[::1]:${port}` },
      { name: 'localhost-native', host: `localhost:${port}` },
      { name: 'ipv6-native', host: `[::1]:${port}` },
    ];
    let controlsAccepted = 0;
    for (const item of controls) {
      const result = await request(url, item);
      if (result.status === 200) controlsAccepted++;
      else failures.push({ name: item.name, expected: 200, status: result.status });
    }
    console.log('MCP_ORIGIN_MATRIX_JSON=' + JSON.stringify({
      vectors: vectors.length, methods: methodCounts,
      controls: controls.length, controlsAccepted,
      failures, pinnedCorpusVersion: 2,
    }));
    assert.deepEqual(failures, []);
    assert.equal(controlsAccepted, controls.length);
  } finally {
    await gw.close();
  }
});

test('valid bearer and OAuth browser clients survive; hostile Origin precedes introspection', async () => {
  const bearer = 'fixture-local-not-production-token-123456789';
  const gw = createGateway({
    deviceId: 'origin-matrix-bearer', cwd: os.tmpdir(),
    host: '127.0.0.1', bearerToken: bearer,
  });
  const { url, port } = await gw.listen();
  let accepted = 0;
  try {
    const success = [
      { origin: 'https://chatgpt.com', token: bearer },
      { origin: 'https://chat.openai.com', token: bearer },
      { origin: `http://127.0.0.1:${port}`, token: bearer },
      { host: 'api.example.test', origin: 'https://api.example.test', token: bearer },
      { host: 'commander.chefgroep.online', origin: 'https://commander.chefgroep.online', token: bearer },
      { token: bearer },
    ];
    for (const s of success) {
      const res = await request(url, s);
      assert.equal(res.status, 200, JSON.stringify(s));
      accepted++;
    }
    for (const [s, expected] of [
      [{ origin: 'https://chatgpt.com' }, 401],
      [{ origin: 'https://chatgpt.com', token: 'wrong-token' }, 401],
      [{ origin: 'https://evil.example', token: bearer }, 403],
      [{ host: 'api.example.test', origin: 'http://api.example.test', token: bearer }, 403],
    ]) {
      const res = await request(url, s);
      assert.equal(res.status, expected, JSON.stringify(s));
    }
    for (const trustedOrigin of ['https://claude.ai', 'https://chatgpt.com']) {
      const preflight = await request(url, { method: 'OPTIONS', origin: trustedOrigin });
      assert.equal(preflight.status, 204, trustedOrigin);
      assert.equal(preflight.headers['access-control-allow-origin'], trustedOrigin, trustedOrigin);
      assert.match(
        preflight.headers['access-control-expose-headers'] || '',
        /\bWWW-Authenticate\b/,
        trustedOrigin
      );
    }
    for (const badOrigin of ['https://evil.example', 'http://claude.ai', 'null']) {
      for (const method of ['OPTIONS', 'POST']) {
        const denied = await request(url, { method, origin: badOrigin });
        assert.equal(denied.status, 403, `${method} ${badOrigin}`);
        assert.equal(denied.headers.vary, 'Origin', `${method} ${badOrigin}`);
        assert.equal(denied.headers['access-control-allow-origin'], undefined, `${method} ${badOrigin}`);
      }
    }
    console.log('MCP_BEARER_MATRIX_JSON=' + JSON.stringify({ accepted, blocked: 4, preflight: 204 }));
  } finally {
    await gw.close();
  }

  const RESOURCE = 'https://commander.example.test/mcp';
  const tokenIssuer = 'https://identity.example.test';
  const introspected = [];
  const oauth = createGateway({
    deviceId: 'origin-matrix-oauth', cwd: os.tmpdir(), host: '127.0.0.1',
    oauth: {
      resource: RESOURCE, authorizationServer: tokenIssuer,
      introspectionUrl: `${tokenIssuer}/introspect`, plane: 'internal',
      serviceToken: 'fixture-only-service-credential-123456789',
      fetchImpl: async (_endpoint, req) => {
        const { token } = JSON.parse(req.body);
        introspected.push(token);
        return Response.json({
          active: true, sub: 'origin-matrix', plane: 'internal', aud: RESOURCE,
          exp: Math.floor(Date.now() / 1000) + 300,
          scope: token === 'read-only' ? 'commander:read' : '',
        });
      },
    },
  });
  const addr = await oauth.listen();
  try {
    const badOrigin = await request(addr.url, { origin: 'https://evil.example', token: 'read-only' });
    assert.equal(badOrigin.status, 403);
    assert.equal(badOrigin.headers.vary, 'Origin');
    assert.equal(badOrigin.headers['access-control-allow-origin'], undefined);
    assert.equal(introspected.length, 0, 'invalid Origin must not trigger OAuth introspection');
    assert.equal(oauth.sessionCount(), 0);
    const badPreflight = await request(addr.url, { method: 'OPTIONS', origin: 'https://evil.example' });
    assert.equal(badPreflight.status, 403);
    assert.equal(badPreflight.headers.vary, 'Origin');
    assert.equal(badPreflight.headers['access-control-allow-origin'], undefined);
    assert.equal(introspected.length, 0);
    const noToken = await request(addr.url, { origin: 'https://chatgpt.com' });
    assert.equal(noToken.status, 401);
    assert.match(noToken.headers['access-control-expose-headers'] || '', /\bWWW-Authenticate\b/);
    assert.equal(introspected.length, 0);
    const good = await request(addr.url, { origin: 'https://chatgpt.com', token: 'read-only' });
    assert.equal(good.status, 200);
    const browserHosted = await request(addr.url, {
      host: 'commander.example.test', origin: 'https://commander.example.test', token: 'read-only',
    });
    assert.equal(browserHosted.status, 200);
    const noScope = await request(addr.url, { origin: 'https://chatgpt.com', token: 'no-scope' });
    assert.equal(noScope.status, 403);
    assert.match(noScope.headers['www-authenticate'] || '', /insufficient_scope/);
    assert.match(noScope.headers['access-control-expose-headers'] || '', /\bWWW-Authenticate\b/);
    const meta = await request(addr.url, { method: 'GET', path: '/.well-known/oauth-protected-resource/mcp' });
    assert.equal(meta.status, 200);
    assert.equal(JSON.parse(meta.body).resource, RESOURCE);
    assert.deepEqual(introspected, ['read-only', 'read-only', 'no-scope']);
    console.log('MCP_OAUTH_MATRIX_JSON=' + JSON.stringify({
      deniedBeforeIntrospection: 2, unauthorizedWithoutToken: 1,
      acceptedValid: 2, insufficientScopeDenied: 1,
      metadataStatus: meta.status, totalIntrospectionCalls: introspected.length,
    }));
  } finally {
    await oauth.close();
  }
});

test('CORS echoes allowed same-origin hosts, omits empty Origin, and excludes /healthz and /graph', async () => {
  const anon = createGateway({ deviceId: 'cors-anon', cwd: os.tmpdir(), host: '127.0.0.1' });
  const { url, port } = await anon.listen();
  try {
    const noOrigin = await request(url, { method: 'POST' });
    assert.equal(noOrigin.status, 200);
    assert.equal(noOrigin.headers['access-control-allow-origin'], undefined);

    for (const [host, origin] of [
      [`127.0.0.1:${port}`, `http://127.0.0.1:${port}`],
      [`localhost:${port}`, `http://localhost:${port}`],
      [`[::1]:${port}`, `http://[::1]:${port}`],
    ]) {
      const preflight = await request(url, { method: 'OPTIONS', host, origin });
      assert.equal(preflight.status, 204, origin);
      assert.equal(preflight.headers['access-control-allow-origin'], origin, origin);

      const postRes = await request(url, { method: 'POST', host, origin });
      assert.equal(postRes.status, 200, origin);
      assert.equal(postRes.headers['access-control-allow-origin'], origin, origin);
    }

    for (const [routePath, method, expectedStatus] of [
      ['/healthz', 'GET', 200],
      ['/graph', 'GET', 200],
      ['/graph', 'POST', 405],
      ['/graph', 'OPTIONS', 405],
    ]) {
      const res = await request(url, {
        method,
        path: routePath,
        origin: 'https://chatgpt.com',
      });
      assert.equal(res.status, expectedStatus, `${method} ${routePath}`);
      assert.equal(res.headers['access-control-allow-origin'], undefined, `${method} ${routePath}`);
      assert.equal(res.headers['access-control-allow-methods'], undefined, `${method} ${routePath}`);
      assert.equal(res.headers['access-control-allow-headers'], undefined, `${method} ${routePath}`);
      assert.equal(res.headers['access-control-expose-headers'], undefined, `${method} ${routePath}`);
    }
  } finally {
    await anon.close();
  }

  const bearer = 'fixture-local-not-production-token-123456789';
  const authed = createGateway({
    deviceId: 'cors-authed',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    bearerToken: bearer,
  });
  const addr = await authed.listen();
  try {
    const sameOriginHttps = await request(addr.url, {
      method: 'POST',
      host: 'commander.chefgroep.online',
      origin: 'https://commander.chefgroep.online',
      token: bearer,
    });
    assert.equal(sameOriginHttps.status, 200);
    assert.equal(
      sameOriginHttps.headers['access-control-allow-origin'],
      'https://commander.chefgroep.online',
    );
    const noOriginAuthed = await request(addr.url, { method: 'POST', token: bearer });
    assert.equal(noOriginAuthed.status, 200);
    assert.equal(noOriginAuthed.headers['access-control-allow-origin'], undefined);
  } finally {
    await authed.close();
  }
});

test('Host validation accepts explicit default ports (:80 on HTTP, :443 on HTTPS) and rejects mismatched ports', async () => {
  const anon = createGateway({ deviceId: 'default-port-anon', cwd: os.tmpdir(), host: '127.0.0.1' });
  const anonAddr = await anon.listen();
  try {
    const httpDefaultPort = await request(anonAddr.url, {
      method: 'POST',
      host: '127.0.0.1:80',
      origin: 'http://127.0.0.1',
    });
    assert.equal(httpDefaultPort.status, 200);

    const httpMismatchedPort = await request(anonAddr.url, {
      method: 'POST',
      host: '127.0.0.1:443',
      origin: 'http://127.0.0.1',
    });
    assert.equal(httpMismatchedPort.status, 403);

    const httpLeadingZeroPort = await request(anonAddr.url, {
      method: 'POST',
      host: '127.0.0.1:080',
    });
    assert.equal(httpLeadingZeroPort.status, 403);
  } finally {
    await anon.close();
  }

  const bearer = 'fixture-default-port-bearer-token-123456';
  const authed = createGateway({
    deviceId: 'default-port-authed',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    bearerToken: bearer,
    oauthAuthorizationServer: 'https://identity.example',
  });
  const addr = await authed.listen();
  try {
    const httpsDefaultPort = await request(addr.url, {
      method: 'POST',
      host: 'commander.chefgroep.online:443',
      origin: 'https://commander.chefgroep.online',
      token: bearer,
    });
    assert.equal(httpsDefaultPort.status, 200);

    const httpsMismatchedPort80 = await request(addr.url, {
      method: 'POST',
      host: 'commander.chefgroep.online:80',
      origin: 'https://commander.chefgroep.online',
      token: bearer,
    });
    assert.equal(httpsMismatchedPort80.status, 403);

    const httpsMismatchedPort8443 = await request(addr.url, {
      method: 'POST',
      host: 'commander.chefgroep.online:8443',
      origin: 'https://commander.chefgroep.online',
      token: bearer,
    });
    assert.equal(httpsMismatchedPort8443.status, 403);

    const metadata = await new Promise((resolve, reject) => {
      const endpoint = new URL(addr.url);
      const req = http.request(
        {
          hostname: endpoint.hostname,
          port: endpoint.port,
          path: '/.well-known/oauth-protected-resource',
          method: 'GET',
          headers: {
            Host: 'commander.chefgroep.online:443',
            'X-Forwarded-Proto': 'https',
          },
        },
        (res) => {
          const chunks = [];
          res.on('data', (part) => chunks.push(part));
          res.on('end', () =>
            resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') })
          );
          res.on('error', reject);
        }
      );
      req.on('error', reject);
      req.end();
    });
    assert.equal(metadata.status, 200);
    assert.equal(JSON.parse(metadata.body).resource, 'https://commander.chefgroep.online/mcp');
  } finally {
    await authed.close();
  }
});

test('mcpBrowserOriginAllowed rejects trusted or allowed Origin when Host header is missing or malformed', () => {
  for (const badHost of [
    undefined,
    '',
    'bad host',
    'user@commander.chefgroep.online',
    'commander.chefgroep.online/path',
    '127.0.0.1:99999',
    '127.0.0.1:080',
  ]) {
    assert.equal(
      mcpBrowserOriginAllowed('https://chatgpt.com', badHost),
      false,
      `trusted origin must reject host=${JSON.stringify(badHost)}`
    );
    assert.equal(
      mcpBrowserOriginAllowed('https://custom.example', badHost, {
        allowedOrigins: ['https://custom.example'],
      }),
      false,
      `allowed origin must reject host=${JSON.stringify(badHost)}`
    );
  }
  assert.equal(mcpBrowserOriginAllowed('https://chatgpt.com', 'commander.chefgroep.online'), true);
  assert.equal(
    mcpBrowserOriginAllowed('https://custom.example', 'commander.chefgroep.online:443', {
      allowedOrigins: ['https://custom.example'],
    }),
    true
  );
});

test('isLoopback recognizes all valid 127.0.0.0/8 and IPv4-mapped loopback peers for X-Forwarded-Proto', () => {
  for (const valid of [
    '127.0.0.1',
    '127.0.0.2',
    '127.0.0.0',
    '127.255.255.254',
    '::1',
    'localhost',
    '::ffff:127.0.0.1',
    '::ffff:127.0.0.2',
  ]) {
    assert.equal(isLoopback(valid), true, `expected loopback for ${valid}`);
  }
  for (const invalid of [
    '',
    null,
    undefined,
    '127.0.0.256',
    '127.0.0.01',
    '127.1',
    '128.0.0.1',
    '10.0.0.1',
    '::ffff:10.0.0.1',
    '::ffff:127.0.0.256',
  ]) {
    assert.equal(isLoopback(invalid), false, `expected non-loopback for ${JSON.stringify(invalid)}`);
  }

  for (const peer of ['127.0.0.2', '::ffff:127.0.0.2']) {
    const resource = protectedResourceUrl({
      headers: {
        host: 'commander.chefgroep.online',
        'x-forwarded-proto': 'https',
      },
      socket: { encrypted: false, remoteAddress: peer },
    });
    assert.equal(resource, 'https://commander.chefgroep.online/mcp', `peer=${peer}`);
  }

  const untrustedPeerResource = protectedResourceUrl({
    headers: {
      host: 'commander.chefgroep.online',
      'x-forwarded-proto': 'https',
    },
    socket: { encrypted: false, remoteAddress: '10.0.0.2' },
  });
  assert.equal(untrustedPeerResource, 'http://commander.chefgroep.online/mcp');
});
