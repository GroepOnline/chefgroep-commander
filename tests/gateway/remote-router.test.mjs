import assert from 'node:assert/strict';
import os from 'node:os';
import test from 'node:test';
import { createGateway } from '../../packages/gateway/src/server.mjs';
import {
  RemoteDeviceRouter,
  RemoteRouteError,
  parseDeviceRoutes,
} from '../../packages/gateway/src/remote-router.mjs';

async function post(url, body, sessionId) {
  const headers = { 'content-type': 'application/json', accept: 'application/json' };
  if (sessionId) headers['mcp-session-id'] = sessionId;
  const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  return {
    status: response.status,
    sessionId: response.headers.get('mcp-session-id'),
    body: await response.json(),
  };
}

test('device routes require explicit secure endpoints', () => {
  assert.deepEqual(parseDeviceRoutes(''), {});
  assert.deepEqual(
    parseDeviceRoutes('{"dev_remote":"https://remote.tailnet.example"}'),
    { dev_remote: 'https://remote.tailnet.example' },
  );
  assert.throws(
    () => parseDeviceRoutes('{"dev_remote":"http://10.0.0.2:18791"}'),
    (err) => err instanceof RemoteRouteError && err.code === 'INVALID_ROUTE',
  );
  assert.throws(
    () => parseDeviceRoutes('{"remote":"https://remote.tailnet.example"}'),
    /invalid device route key/,
  );
});

function trackSetTimeoutDelays() {
  const delays = [];
  const original = globalThis.setTimeout;
  globalThis.setTimeout = (fn, delay, ...args) => {
    delays.push(delay);
    return original(fn, delay, ...args);
  };
  return {
    delays,
    restore: () => {
      globalThis.setTimeout = original;
    },
  };
}

function jsonResponse(body, { status = 200, sessionId = null } = {}) {
  const headers = { 'content-type': 'application/json' };
  if (sessionId) headers['mcp-session-id'] = sessionId;
  return new Response(JSON.stringify(body), { status, headers });
}

test('remote router fail-closes when the selected execution adapter is offline', async () => {
  const { DeviceRegistry } = await import('../../packages/policy/src/index.js');
  let fetchCalls = 0;
  const registry = new DeviceRegistry({ devices: [{
    device_id: 'dev_remote',
    lifecycle: 'active',
    health: 'healthy',
    capabilities: ['process.exec:trusted'],
    adapters: { rdc: { health: 'offline', credential_state: 'valid' } },
  }] });
  const router = new RemoteDeviceRouter({
    routes: { dev_remote: 'https://remote.tailnet.example' },
    fetchImpl: async () => { fetchCalls += 1; throw new Error('must not fetch'); },
    deviceRegistry: registry,
    adapterName: 'rdc',
  });
  await assert.rejects(
    () => router.forward('dev_remote', { jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    (err) => err instanceof RemoteRouteError && err.code === 'DEVICE_ROUTE_INELIGIBLE',
  );
  assert.equal(fetchCalls, 0);
});

test('remote router forwards only when registry lifecycle, host and adapter state are eligible', async () => {
  const { DeviceRegistry } = await import('../../packages/policy/src/index.js');
  let call = 0;
  const registry = new DeviceRegistry({ devices: [{
    device_id: 'dev_remote',
    lifecycle: 'active',
    health: 'degraded',
    capabilities: ['process.exec:trusted'],
    adapters: { rdc: { health: 'healthy', credential_state: 'valid' } },
  }] });
  const router = new RemoteDeviceRouter({
    routes: { dev_remote: 'https://remote.tailnet.example' },
    deviceRegistry: registry,
    adapterName: 'rdc',
    fetchImpl: async () => {
      call += 1;
      if (call === 1) return jsonResponse({ jsonrpc: '2.0', id: 'route-init-dev_remote', result: {} }, { sessionId: 's1' });
      return jsonResponse({ jsonrpc: '2.0', id: 2, result: { routed: true } });
    },
  });
  const result = await router.forward('dev_remote', { jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.equal(result.result.routed, true);
  assert.equal(call, 2);
});

test('remote router requires the device capability implied by the requested tool', async () => {
  const { DeviceRegistry } = await import('../../packages/policy/src/index.js');
  let fetchCalls = 0;
  const registry = new DeviceRegistry({ devices: [{
    device_id: 'dev_remote', lifecycle: 'active', health: 'healthy',
    capabilities: ['process.exec:trusted'],
    adapters: { rdc: { health: 'healthy', credential_state: 'valid' } },
  }] });
  const router = new RemoteDeviceRouter({
    routes: { dev_remote: 'https://remote.tailnet.example' },
    fetchImpl: async () => { fetchCalls += 1; throw new Error('must not fetch'); },
    deviceRegistry: registry,
    adapterName: 'rdc',
  });
  await assert.rejects(
    () => router.forward('dev_remote', {
      jsonrpc: '2.0', id: 3, method: 'tools/call',
      params: { name: 'machine.screenshot', arguments: { device_id: 'dev_remote' } },
    }),
    (err) => err instanceof RemoteRouteError && err.code === 'DEVICE_ROUTE_INELIGIBLE',
  );
  assert.equal(fetchCalls, 0);
});

test('forward abort uses constructor timeoutMs by default', async () => {
  const { delays, restore } = trackSetTimeoutDelays();
  try {
    let call = 0;
    const fakeFetch = async () => {
      call += 1;
      if (call === 1) {
        return jsonResponse({ jsonrpc: '2.0', id: 'route-init-dev_remote', result: {} }, { sessionId: 'remote-session-1' });
      }
      return jsonResponse({ jsonrpc: '2.0', id: 42, result: { routed: true } });
    };
    const router = new RemoteDeviceRouter({
      routes: { dev_remote: 'https://remote.tailnet.example' },
      fetchImpl: fakeFetch,
      timeoutMs: 15_000,
    });
    await router.forward('dev_remote', {
      jsonrpc: '2.0',
      id: 42,
      method: 'tools/call',
      params: { name: 'machine.run', arguments: { device_id: 'dev_remote', command: 'true' } },
    });
    assert.deepEqual(delays, [15_000, 15_000]);
  } finally {
    restore();
  }
});

test('forward accepts per-call timeoutMs override for screenshot tool posts', async () => {
  const { delays, restore } = trackSetTimeoutDelays();
  try {
    let call = 0;
    const fakeFetch = async () => {
      call += 1;
      if (call === 1) {
        return jsonResponse({ jsonrpc: '2.0', id: 'route-init-dev_remote', result: {} }, { sessionId: 'remote-session-1' });
      }
      return jsonResponse({ jsonrpc: '2.0', id: 99, result: { routed: true } });
    };
    const router = new RemoteDeviceRouter({
      routes: { dev_remote: 'https://remote.tailnet.example' },
      fetchImpl: fakeFetch,
      timeoutMs: 15_000,
    });
    await router.forward(
      'dev_remote',
      {
        jsonrpc: '2.0',
        id: 99,
        method: 'tools/call',
        params: { name: 'machine.screenshot', arguments: { device_id: 'dev_remote' } },
      },
      { timeoutMs: 40_000 },
    );
    assert.deepEqual(delays, [15_000, 40_000]);
  } finally {
    restore();
  }
});

test('initialize hop keeps constructor timeout when forward override is set', async () => {
  const { delays, restore } = trackSetTimeoutDelays();
  try {
    let call = 0;
    const fakeFetch = async () => {
      call += 1;
      if (call === 1) {
        return jsonResponse({ jsonrpc: '2.0', id: 'route-init-dev_remote', result: {} }, { sessionId: 'remote-session-1' });
      }
      return jsonResponse({ jsonrpc: '2.0', id: 1, result: { routed: true } });
    };
    const router = new RemoteDeviceRouter({
      routes: { dev_remote: 'https://remote.tailnet.example' },
      fetchImpl: fakeFetch,
      timeoutMs: 15_000,
    });
    await router.forward(
      'dev_remote',
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'machine.screenshot', arguments: {} } },
      { timeoutMs: 40_000 },
    );
    assert.deepEqual(delays, [15_000, 40_000]);
  } finally {
    restore();
  }
});

test('404 retry tools/call post keeps per-call timeoutMs and re-initialize stays constructor', async () => {
  const { delays, restore } = trackSetTimeoutDelays();
  try {
    let call = 0;
    const fakeFetch = async () => {
      call += 1;
      if (call === 1) {
        return jsonResponse({ jsonrpc: '2.0', id: 'route-init-dev_remote', result: {} }, { sessionId: 'stale-session' });
      }
      if (call === 2) {
        return jsonResponse({ jsonrpc: '2.0', id: 7, error: { code: -32001, message: 'gone' } }, { status: 404 });
      }
      if (call === 3) {
        return jsonResponse({ jsonrpc: '2.0', id: 'route-init-dev_remote', result: {} }, { sessionId: 'fresh-session' });
      }
      return jsonResponse({ jsonrpc: '2.0', id: 7, result: { routed: true } });
    };
    const router = new RemoteDeviceRouter({
      routes: { dev_remote: 'https://remote.tailnet.example' },
      fetchImpl: fakeFetch,
      timeoutMs: 15_000,
    });
    await router.forward(
      'dev_remote',
      {
        jsonrpc: '2.0',
        id: 7,
        method: 'tools/call',
        params: { name: 'machine.screenshot', arguments: { device_id: 'dev_remote' } },
      },
      { timeoutMs: 40_000 },
    );
    assert.deepEqual(delays, [15_000, 40_000, 15_000, 40_000]);
  } finally {
    restore();
  }
});

test('remote router initializes MCP once and preserves tool call identity', async () => {
  const calls = [];
  const fakeFetch = async (url, options) => {
    calls.push({ url, headers: options.headers, body: JSON.parse(options.body) });
    if (calls.length === 1) {
      return new Response(JSON.stringify({ jsonrpc: '2.0', id: calls[0].body.id, result: {} }), {
        status: 200,
        headers: { 'mcp-session-id': 'remote-session-1', 'content-type': 'application/json' },
      });
    }
    return new Response(
      JSON.stringify({ jsonrpc: '2.0', id: calls.at(-1).body.id, result: { routed: true } }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    );
  };
  const router = new RemoteDeviceRouter({
    routes: { dev_remote: 'https://remote.tailnet.example' },
    fetchImpl: fakeFetch,
    bearerToken: 'route-token-0123456789abcdef',
  });

  const request = {
    jsonrpc: '2.0',
    id: 42,
    method: 'tools/call',
    params: { name: 'machine.run', arguments: { device_id: 'dev_remote', command: 'true' } },
  };
  const first = await router.forward('dev_remote', request);
  const second = await router.forward('dev_remote', { ...request, id: 43 });

  assert.equal(first.result.routed, true);
  assert.equal(second.id, 43);
  assert.equal(calls.length, 3);
  assert.equal(calls[0].body.method, 'initialize');
  assert.equal(calls[1].body.id, 42);
  assert.equal(calls[0].headers.authorization, 'Bearer route-token-0123456789abcdef');
  assert.equal(calls[1].headers.authorization, 'Bearer route-token-0123456789abcdef');
  assert.equal(calls[1].headers['mcp-session-id'], 'remote-session-1');
  assert.equal(calls[2].headers['mcp-session-id'], 'remote-session-1');
  assert.equal(calls[1].url, 'https://remote.tailnet.example/mcp');
});

test('gateway forwards explicit non-local device calls through injected router', async () => {
  const forwarded = [];
  const remoteRouter = {
    size: 1,
    has: (deviceId) => deviceId === 'dev_remote',
    forward: async (deviceId, msg, options) => {
      forwarded.push({ deviceId, msg, options });
      return {
        jsonrpc: '2.0',
        id: msg.id,
        result: { structuredContent: { device_id: deviceId, status: 'exited' }, isError: false },
      };
    },
  };
  const gateway = createGateway({
    deviceId: 'dev_local',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    remoteRouter,
    screenRequireAuth: false,
  });
  const listening = await gateway.listen();
  try {
    const init = await post(listening.url, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {} },
    });
    assert.equal(init.status, 200);

    const routed = await post(
      listening.url,
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'machine.run',
          arguments: { device_id: 'dev_remote', command: 'true' },
        },
      },
      init.sessionId,
    );
    assert.equal(routed.status, 200);
    assert.equal(routed.body.result.structuredContent.device_id, 'dev_remote');
    assert.equal(forwarded.length, 1);
    assert.equal(forwarded[0].msg.id, 2);
    assert.equal(forwarded[0].options, undefined);

    const health = await fetch(listening.healthUrl).then((response) => response.json());
    assert.equal(health.remote_routes, 1);
  } finally {
    await gateway.close();
  }
});

test('unauthenticated machine.run does not remote-forward when gateway auth is required', async () => {
  const forwarded = [];
  const remoteRouter = {
    size: 1,
    has: (deviceId) => deviceId === 'dev_remote',
    forward: async (deviceId, msg) => {
      forwarded.push({ deviceId, msg });
      return { jsonrpc: '2.0', id: msg.id, result: { isError: false } };
    },
  };
  const gateway = createGateway({
    deviceId: 'dev_local',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    remoteRouter,
  });
  const listening = await gateway.listen();
  try {
    const init = await post(listening.url, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-06-18', capabilities: {} },
    });
    const routed = await post(
      listening.url,
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'machine.run',
          arguments: { device_id: 'dev_remote', command: 'true' },
        },
      },
      init.sessionId,
    );
    assert.equal(routed.status, 200);
    assert.equal(routed.body.error.code, -32007);
    assert.equal(routed.body.error.data.code, 'GATEWAY_AUTH_REQUIRED');
    assert.equal(forwarded.length, 0);
  } finally {
    await gateway.close();
  }
});
