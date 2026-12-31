import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import yaml from 'yaml';
import {
  createGateway,
  isRemoteGatewayBind,
  resolveGatewayBind,
} from '../../packages/gateway/src/server.mjs';

test('resolveGatewayBind still refuses 0.0.0.0 by default (ADR-0006)', () => {
  assert.throws(() => resolveGatewayBind({ host: '0.0.0.0' }), /not loopback/);
  assert.throws(() => resolveGatewayBind({ host: '::' }), /not loopback/);
  assert.throws(
    () => resolveGatewayBind({ host: '*', allowManagedContainerBind: true }),
    /not loopback/
  );
  assert.throws(
    () => resolveGatewayBind({ fleetHost: '0.0.0.0', allowManagedContainerBind: true }),
    /not loopback/
  );
});

test('managed container bind (Cloud Run) fails closed without authentication', () => {
  const bind = resolveGatewayBind({ allowManagedContainerBind: true });
  assert.equal(bind.host, '0.0.0.0');
  assert.equal(isRemoteGatewayBind(bind), true);
  assert.throws(
    () =>
      createGateway({
        deviceId: 'dev-cloud-run',
        allowManagedContainerBind: true,
      }),
    (err) => err?.code === 'REMOTE_BIND_AUTH_REQUIRED'
  );
});

test('authenticated managed container bind serves /healthz and Gemini/AGY MCP', async (t) => {
  const token = 'cloud-run-test-bearer';
  const gw = createGateway({
    deviceId: 'dev-cloud-run',
    host: '0.0.0.0',
    port: 0,
    allowManagedContainerBind: true,
    bearerToken: token,
    appUi: true,
  });
  const listening = await gw.listen();
  t.after(() => gw.close());

  const health = await fetch(`http://127.0.0.1:${listening.port}/healthz`);
  assert.equal(health.status, 200);
  const healthJson = await health.json();
  assert.equal(healthJson.device_id, 'dev-cloud-run');
  assert.equal(healthJson.auth_required, true);

  const unauth = await fetch(`http://127.0.0.1:${listening.port}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 't', version: '1' },
      },
    }),
  });
  assert.equal(unauth.status, 401);

  const init = await fetch(`http://127.0.0.1:${listening.port}/mcp`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      origin: 'https://gemini.google.com',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'gemini', version: '1' },
      },
    }),
  });
  assert.equal(init.status, 200);
  assert.equal(init.headers.get('access-control-allow-origin'), 'https://gemini.google.com');
  assert.equal(init.headers.get('vary'), 'Origin');
});

test('managed container bind on :: serves requests without crashing', async (t) => {
  const gw = createGateway({
    deviceId: 'dev-cloud-run',
    host: '::',
    port: 0,
    allowManagedContainerBind: true,
    bearerToken: 'cloud-run-test-bearer',
  });
  const listening = await gw.listen();
  t.after(() => gw.close());

  // A bare IPv6 bind address must be bracketed before it is a URL authority;
  // an unbracketed `http://::` base made `new URL(req.url, base)` throw on
  // every request, which rejects the async handler and kills the process.
  const parsed = new URL(listening.healthUrl);
  assert.equal(parsed.hostname, '[::]');

  const health = await fetch(`http://[::1]:${listening.port}/healthz`);
  assert.equal(health.status, 200);
  const healthJson = await health.json();
  assert.equal(healthJson.device_id, 'dev-cloud-run');
  assert.equal(healthJson.auth_required, true);

  const unauth = await fetch(`http://[::1]:${listening.port}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 't', version: '1' },
      },
    }),
  });
  assert.equal(unauth.status, 401);
});

test('deploy/gcp/cloud-run-service.yaml is valid, fail-closed, and secret-free', () => {
  const raw = fs.readFileSync(
    new URL('../../deploy/gcp/cloud-run-service.yaml', import.meta.url),
    'utf8'
  );
  const doc = yaml.parse(raw);
  assert.equal(doc.apiVersion, 'serving.knative.dev/v1');
  assert.equal(doc.kind, 'Service');
  const container = doc.spec.template.spec.containers[0];
  const envMap = Object.fromEntries(container.env.map((item) => [item.name, item.value]));
  assert.equal(envMap.COMMANDER_MANAGED_CONTAINER_BIND, '1');
  assert.equal(envMap.COMMANDER_APP_UI, '1');
  assert.equal(envMap.COMMANDER_BEARER_TOKEN_FILE, '/run/secrets/commander-bearer/token');
  assert.equal(envMap.COMMANDER_OAUTH_RESOURCE, 'https://commander.chefgroep.online/mcp');
  assert.equal(envMap.COMMANDER_OAUTH_AUTHORIZATION_SERVER, 'https://auth.chefgroep.online');
  assert.equal(envMap.COMMANDER_OAUTH_PLANE, 'internal');
  assert.equal(
    envMap.COMMANDER_OAUTH_JWKS_URL,
    'https://auth.chefgroep.online/.well-known/jwks.json'
  );
  assert.equal(envMap.COMMANDER_OAUTH_INTROSPECTION_URL, undefined);
  assert.equal(envMap.COMMANDER_OAUTH_SERVICE_TOKEN_FILE, undefined);
  assert.equal(container.startupProbe.httpGet.path, '/healthz');
  assert.equal(container.livenessProbe.httpGet.path, '/healthz');
  assert.equal(doc.spec.template.spec.volumes[0].secret.secretName, 'commander-gateway-bearer');
  assert.doesNotMatch(raw, /Bearer\s+[A-Za-z0-9._-]{12,}/i);
});
