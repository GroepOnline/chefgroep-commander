import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import http from 'node:http';
import os from 'node:os';
import test from 'node:test';
import { SUPPORTED_MCP_PROTOCOL_VERSIONS } from '../../packages/gateway/src/mcp-version.mjs';
import { protectedResourceUrl } from '../../packages/gateway/src/mcp-host.mjs';
import { OAUTH_SCOPES } from '../../packages/gateway/src/oauth.mjs';
import { createGateway } from '../../packages/gateway/src/server.mjs';
import {
  MCP_APP_MIME_TYPE,
  SERVER_CARD_PATH,
  buildGatewayServerCard,
  gatewayCapabilities,
  handleServerCardRequest,
} from '../../packages/gateway/src/server-card.mjs';

const BEARER_TOKEN = 'server-card-secret-token-value';
const SERVICE_TOKEN = crypto.randomBytes(24).toString('base64url');
const OAUTH_RESOURCE = 'https://commander.example/mcp';
const OAUTH_ISSUER = 'https://identity.example';

function rawRequest({ port, method = 'GET', path = SERVER_CARD_PATH, headers = {} }) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port,
        method,
        path,
        headers,
        setHost: false,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          resolve({
            status: res.statusCode,
            headers: res.headers,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );
    req.on('error', reject);
    req.end();
  });
}

test('gatewayCapabilities includes MCP Apps extension only when appSurface is active', () => {
  assert.deepEqual(gatewayCapabilities(null), {
    tools: { listChanged: false },
  });
  assert.deepEqual(gatewayCapabilities({}), {
    tools: { listChanged: false },
    resources: { listChanged: false },
    extensions: {
      'io.modelcontextprotocol/ui': {
        mimeTypes: [MCP_APP_MIME_TYPE],
      },
    },
  });
});

test('buildGatewayServerCard reflects live capabilities and authentication modes', () => {
  const endpoint = 'https://commander.example/mcp';
  const anonymous = buildGatewayServerCard({
    endpoint,
    releaseIdentity: { version: '1.2.3' },
    appSurface: null,
    oauth: null,
    authorizationServer: null,
    bearerToken: null,
    authConfigured: false,
  });
  assert.equal(anonymous.schemaVersion, '1.0');
  assert.deepEqual(anonymous.serverInfo, {
    name: 'chefgroep-commander-gateway',
    version: '1.2.3',
  });
  assert.equal(anonymous.endpoint, endpoint);
  assert.equal(anonymous.transport, 'streamable-http');
  assert.deepEqual(anonymous.supportedProtocolVersions, [...SUPPORTED_MCP_PROTOCOL_VERSIONS]);
  assert.deepEqual(anonymous.capabilities, { tools: { listChanged: false } });
  assert.deepEqual(anonymous.authentication, { required: false, type: 'none' });

  const bearerWithoutOauth = buildGatewayServerCard({
    endpoint,
    releaseIdentity: { version: '1.2.3' },
    appSurface: {},
    oauth: null,
    authorizationServer: OAUTH_ISSUER,
    bearerToken: BEARER_TOKEN,
    authConfigured: true,
  });
  assert.deepEqual(bearerWithoutOauth.capabilities.extensions, {
    'io.modelcontextprotocol/ui': {
      mimeTypes: ['text/html;profile=mcp-app'],
    },
  });
  assert.deepEqual(bearerWithoutOauth.authentication, {
    required: true,
    type: 'bearer',
    bearerMethodsSupported: ['header'],
  });

  const authServerOnlyAnonymous = buildGatewayServerCard({
    endpoint,
    releaseIdentity: { version: '1.2.3' },
    appSurface: null,
    oauth: null,
    authorizationServer: OAUTH_ISSUER,
    bearerToken: null,
    authConfigured: false,
  });
  assert.deepEqual(authServerOnlyAnonymous.authentication, {
    required: false,
    type: 'none',
  });

  const oauthWithTrailingSlashes = buildGatewayServerCard({
    endpoint,
    releaseIdentity: { version: '1.2.3' },
    appSurface: {},
    oauth: {
      authorizationServer: `${OAUTH_ISSUER}///`,
      resource: OAUTH_RESOURCE,
      metadataUrl: 'https://commander.example/.well-known/oauth-protected-resource/mcp',
    },
    bearerToken: null,
    authConfigured: true,
  });
  assert.deepEqual(oauthWithTrailingSlashes.authentication, {
    required: true,
    type: 'oauth2',
    protocol: 'oauth2.1',
    issuer: OAUTH_ISSUER,
    resource: OAUTH_RESOURCE,
    protectedResourceMetadata: 'https://commander.example/.well-known/oauth-protected-resource/mcp',
    authorizationServerMetadata: `${OAUTH_ISSUER}/.well-known/oauth-authorization-server`,
    scopesSupported: [...OAUTH_SCOPES],
    bearerMethodsSupported: ['header'],
  });
});

test('handleServerCardRequest returns 405 with Allow: GET for non-GET methods including OPTIONS', () => {
  for (const method of ['OPTIONS', 'POST', 'HEAD']) {
    let statusCode = null;
    let responseHeaders = null;
    let body = '';
    handleServerCardRequest(
      { method },
      {
        writeHead(status, headers) {
          statusCode = status;
          responseHeaders = headers;
        },
        end(chunk) {
          body = chunk;
        },
      },
      {
        headers: { Vary: 'Origin' },
        resolveEndpoint: () => OAUTH_RESOURCE,
        releaseIdentity: { version: '1.2.3' },
        appSurface: null,
        oauth: null,
        bearerToken: null,
        authConfigured: false,
      }
    );
    assert.equal(statusCode, 405, method);
    assert.equal(responseHeaders.Allow, 'GET', method);
    assert.equal(responseHeaders['Cache-Control'], 'no-store', method);
    assert.deepEqual(JSON.parse(body), { error: 'method not allowed' });
  }
});

test('GET /.well-known/mcp/server-card.json serves unauthenticated metadata with appUi enabled and bearer auth', async (t) => {
  const gw = createGateway({
    deviceId: 'dev-secret-inventory-name',
    cwd: os.tmpdir(),
    bearerToken: BEARER_TOKEN,
    appUi: true,
  });
  const addr = await gw.listen();
  t.after(() => gw.close());

  const res = await fetch(new URL(SERVER_CARD_PATH, addr.url), {
    headers: { Origin: 'https://chatgpt.com' },
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/json');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('access-control-allow-origin'), 'https://chatgpt.com');
  assert.equal(res.headers.get('vary'), 'Origin');

  const rawText = await res.text();
  assert.equal(rawText.includes(BEARER_TOKEN), false);
  assert.equal(rawText.includes('dev-secret-inventory-name'), false);

  const card = JSON.parse(rawText);
  assert.equal(card.schemaVersion, '1.0');
  assert.equal(card.serverInfo.name, 'chefgroep-commander-gateway');
  assert.equal(typeof card.serverInfo.version, 'string');
  assert.equal(card.title, 'ChefGroep Commander');
  assert.equal(typeof card.description, 'string');
  assert.equal(card.endpoint, addr.url);
  assert.equal(card.transport, 'streamable-http');
  assert.deepEqual(card.supportedProtocolVersions, [...SUPPORTED_MCP_PROTOCOL_VERSIONS]);
  assert.deepEqual(card.capabilities, {
    tools: { listChanged: false },
    resources: { listChanged: false },
    extensions: {
      'io.modelcontextprotocol/ui': {
        mimeTypes: ['text/html;profile=mcp-app'],
      },
    },
  });
  assert.deepEqual(card.authentication, {
    required: true,
    type: 'bearer',
    bearerMethodsSupported: ['header'],
  });
});

test('GET /.well-known/mcp/server-card.json omits UI capabilities when appUi is disabled and reflects anonymous loopback', async (t) => {
  const gw = createGateway({
    deviceId: 'dev-headless',
    cwd: os.tmpdir(),
    appUi: false,
  });
  const addr = await gw.listen();
  t.after(() => gw.close());

  const res = await fetch(new URL(SERVER_CARD_PATH, addr.url));
  assert.equal(res.status, 200);
  const card = await res.json();
  assert.deepEqual(card.capabilities, { tools: { listChanged: false } });
  assert.equal(card.capabilities.resources, undefined);
  assert.equal(card.capabilities.extensions, undefined);
  assert.deepEqual(card.authentication, { required: false, type: 'none' });
});

test('GET /.well-known/mcp/server-card.json advertises OAuth metadata without leaking secrets', async (t) => {
  const gw = createGateway({
    deviceId: 'dev-oauth-card',
    cwd: os.tmpdir(),
    appUi: true,
    oauth: {
      resource: OAUTH_RESOURCE,
      authorizationServer: OAUTH_ISSUER,
      introspectionUrl: `${OAUTH_ISSUER}/v1/introspect`,
      serviceToken: SERVICE_TOKEN,
      plane: 'internal',
    },
  });
  const addr = await gw.listen();
  t.after(() => gw.close());

  const res = await fetch(new URL(SERVER_CARD_PATH, addr.url));
  assert.equal(res.status, 200);
  const rawText = await res.text();
  assert.equal(rawText.includes(SERVICE_TOKEN), false);
  assert.equal(rawText.includes('dev-oauth-card'), false);
  assert.equal(rawText.includes('/v1/introspect'), false);

  const card = JSON.parse(rawText);
  assert.equal(card.endpoint, OAUTH_RESOURCE);
  assert.deepEqual(card.authentication, {
    required: true,
    type: 'oauth2',
    protocol: 'oauth2.1',
    issuer: OAUTH_ISSUER,
    resource: OAUTH_RESOURCE,
    protectedResourceMetadata: 'https://commander.example/.well-known/oauth-protected-resource/mcp',
    authorizationServerMetadata: `${OAUTH_ISSUER}/.well-known/oauth-authorization-server`,
    scopesSupported: [...OAUTH_SCOPES],
    bearerMethodsSupported: ['header'],
  });
});

test('GET /.well-known/mcp/server-card.json advertises bearer auth when authorizationServer is set without an OAuth authenticator', async (t) => {
  const gw = createGateway({
    deviceId: 'dev-bearer-auth-server',
    cwd: os.tmpdir(),
    bearerToken: BEARER_TOKEN,
    oauthAuthorizationServer: OAUTH_ISSUER,
    appUi: true,
  });
  const addr = await gw.listen();
  t.after(() => gw.close());

  const res = await fetch(new URL(SERVER_CARD_PATH, addr.url));
  assert.equal(res.status, 200);
  const card = await res.json();
  assert.deepEqual(card.authentication, {
    required: true,
    type: 'bearer',
    bearerMethodsSupported: ['header'],
  });
});

test('OPTIONS /.well-known/mcp/server-card.json returns 204 with CORS headers and unsupported methods return 405', async (t) => {
  const gw = createGateway({
    deviceId: 'dev-cors-card',
    cwd: os.tmpdir(),
    bearerToken: BEARER_TOKEN,
    appUi: true,
  });
  const addr = await gw.listen();
  t.after(() => gw.close());

  const preflight = await fetch(new URL(SERVER_CARD_PATH, addr.url), {
    method: 'OPTIONS',
    headers: { Origin: 'https://claude.ai' },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://claude.ai');
  assert.match(preflight.headers.get('access-control-allow-methods') || '', /\bGET\b/);
  assert.match(preflight.headers.get('access-control-allow-methods') || '', /\bOPTIONS\b/);
  assert.equal(preflight.headers.get('vary'), 'Origin');

  for (const method of ['POST', 'PUT', 'DELETE']) {
    const res = await fetch(new URL(SERVER_CARD_PATH, addr.url), { method });
    assert.equal(res.status, 405, method);
    assert.equal(res.headers.get('allow'), 'GET', method);
    assert.deepEqual(await res.json(), { error: 'method not allowed' });
  }
});

test('GET /.well-known/mcp/server-card.json rejects malformed Host headers with HTTP 400', async (t) => {
  const gw = createGateway({
    deviceId: 'dev-host-card',
    cwd: os.tmpdir(),
    bearerToken: BEARER_TOKEN,
    appUi: true,
  });
  const addr = await gw.listen();
  t.after(() => gw.close());

  const port = Number(new URL(addr.url).port);
  for (const badHost of ['evil.example/inject', 'bad host', 'evil.example:99999', '']) {
    const res = await rawRequest({
      port,
      method: 'GET',
      path: SERVER_CARD_PATH,
      headers: { Host: badHost },
    });
    assert.equal(res.status, 400, `Host=${JSON.stringify(badHost)}`);
    assert.equal(res.headers['content-type'], 'application/json');
    assert.equal(res.headers['cache-control'], 'no-store');
    assert.deepEqual(JSON.parse(res.text), { error: 'invalid host' });
  }
});

test('handleServerCardRequest pins endpoint to oauth.resource for direct callers', () => {
  let statusCode = null;
  let body = '';
  handleServerCardRequest(
    { method: 'GET' },
    {
      writeHead(status) {
        statusCode = status;
      },
      end(chunk) {
        body = chunk;
      },
    },
    {
      headers: { Vary: 'Origin' },
      resolveEndpoint: () => 'http://127.0.0.1:8080/mcp',
      releaseIdentity: { version: '1.2.3' },
      appSurface: {},
      oauth: {
        authorizationServer: OAUTH_ISSUER,
        resource: OAUTH_RESOURCE,
        metadataUrl: 'https://commander.example/.well-known/oauth-protected-resource/mcp',
      },
      bearerToken: null,
      authConfigured: true,
    }
  );
  assert.equal(statusCode, 200);
  const card = JSON.parse(body);
  assert.equal(card.endpoint, OAUTH_RESOURCE);
  assert.equal(card.authentication.resource, OAUTH_RESOURCE);
});

test('GET /.well-known/mcp/server-card.json stays pinned to oauth.resource under untrusted Host and proxy headers', async (t) => {
  const gw = createGateway({
    deviceId: 'dev-oauth-pinned',
    cwd: os.tmpdir(),
    appUi: true,
    oauth: {
      resource: OAUTH_RESOURCE,
      authorizationServer: OAUTH_ISSUER,
      introspectionUrl: `${OAUTH_ISSUER}/v1/introspect`,
      serviceToken: SERVICE_TOKEN,
      plane: 'internal',
    },
  });
  const addr = await gw.listen();
  t.after(() => gw.close());

  const port = Number(new URL(addr.url).port);
  for (const headers of [
    { Host: 'evil.example' },
    { Host: 'evil.example', 'X-Forwarded-Proto': 'http' },
    { Host: `127.0.0.1:${port}`, 'X-Forwarded-Proto': 'http' },
  ]) {
    const res = await rawRequest({
      port,
      method: 'GET',
      path: SERVER_CARD_PATH,
      headers,
    });
    assert.equal(res.status, 200, JSON.stringify(headers));
    const card = JSON.parse(res.text);
    assert.equal(card.endpoint, OAUTH_RESOURCE, JSON.stringify(headers));
    assert.equal(card.authentication.resource, OAUTH_RESOURCE, JSON.stringify(headers));
  }

  // Non-loopback proxy peers with X-Forwarded-Proto must not poison host-validated resolution either.
  assert.equal(
    protectedResourceUrl(
      {
        headers: { host: 'evil.example', 'x-forwarded-proto': 'https' },
        socket: { encrypted: false, remoteAddress: '10.128.0.15' },
      },
      { allowLoopback: true, allowedHosts: [] }
    ),
    null
  );
  assert.equal(
    protectedResourceUrl(
      {
        headers: { host: '100.64.1.2:8080', 'x-forwarded-proto': 'https' },
        socket: { encrypted: false, remoteAddress: '10.128.0.15' },
      },
      { allowLoopback: true, allowedHosts: ['100.64.1.2'] }
    ),
    'http://100.64.1.2:8080/mcp'
  );
});

test('GET /.well-known/mcp/server-card.json rejects untrusted Host headers when OAuth is unconfigured and allows loopback Hosts', async (t) => {
  for (const [label, gwOptions] of [
    ['anonymous-loopback', { deviceId: 'dev-anon-host', cwd: os.tmpdir(), appUi: false }],
    [
      'bearer-loopback',
      { deviceId: 'dev-bearer-host', cwd: os.tmpdir(), bearerToken: BEARER_TOKEN, appUi: true },
    ],
  ]) {
    const gw = createGateway(gwOptions);
    const addr = await gw.listen();
    t.after(() => gw.close());
    const port = Number(new URL(addr.url).port);

    for (const untrustedHost of [
      'evil.example',
      'evil.example:8080',
      '10.0.0.1:8080',
      '127.0.0.2:8080',
    ]) {
      const res = await rawRequest({
        port,
        method: 'GET',
        path: SERVER_CARD_PATH,
        headers: { Host: untrustedHost },
      });
      assert.equal(res.status, 400, `${label} Host=${untrustedHost}`);
      assert.equal(
        res.headers['content-type'],
        'application/json',
        `${label} Host=${untrustedHost}`
      );
      assert.equal(res.headers['cache-control'], 'no-store', `${label} Host=${untrustedHost}`);
      assert.deepEqual(
        JSON.parse(res.text),
        { error: 'invalid host' },
        `${label} Host=${untrustedHost}`
      );
    }

    for (const loopbackHost of [`127.0.0.1:${port}`, `localhost:${port}`]) {
      const res = await rawRequest({
        port,
        method: 'GET',
        path: SERVER_CARD_PATH,
        headers: { Host: loopbackHost },
      });
      assert.equal(res.status, 200, `${label} Host=${loopbackHost}`);
      const card = JSON.parse(res.text);
      assert.equal(card.endpoint, `http://${loopbackHost}/mcp`, `${label} Host=${loopbackHost}`);
    }
  }
});
