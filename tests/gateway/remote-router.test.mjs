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
  assert.deepEqual(parseDeviceRoutes('{"dev_remote":"https://remote.tailnet.example"}'), {
    dev_remote: 'https://remote.tailnet.example',
  });
  assert.throws(
    () => parseDeviceRoutes('{"dev_remote":"http://10.0.0.2:18791"}'),
    (err) => err instanceof RemoteRouteError && err.code === 'INVALID_ROUTE'
  );
  assert.throws(
    () => parseDeviceRoutes('{"remote":"https://remote.tailnet.example"}'),
    /invalid device route key/
  );
});

test('one authenticated Commander gateway discovers multiple devices without opening remote sessions', async () => {
  const { DeviceRegistry } = await import('../../packages/policy/src/index.js');
  let remoteFetches = 0;
  const remoteRouter = new RemoteDeviceRouter({
    routes: {
      dev_healthy: 'https://healthy.private.example',
      dev_offline: 'https://offline.private.example',
    },
    deviceRegistry: new DeviceRegistry({
      devices: [
        {
          device_id: 'dev_healthy',
          health: 'healthy',
          lifecycle: 'active',
          capabilities: ['process.exec:trusted'],
          adapters: { 'commander-http': { health: 'healthy', credential_state: 'valid' } },
        },
        {
          device_id: 'dev_offline',
          health: 'offline',
          lifecycle: 'maintenance',
          capabilities: [],
          adapters: { 'commander-http': { health: 'offline', credential_state: 'expired' } },
        },
      ],
    }),
    fetchImpl: async () => {
      remoteFetches += 1;
      throw new Error('discovery must not probe remote hosts');
    },
  });
  const secret = 'commander-discovery-test-bearer';
  const gateway = createGateway({
    deviceId: 'dev_gateway',
    cwd: os.tmpdir(),
    remoteRouter,
    bearerToken: secret,
  });
  const { url } = await gateway.listen();
  const rpc = async (message, sessionId = null, token = secret) => {
    const headers = { 'content-type': 'application/json', accept: 'application/json' };
    if (token) headers.authorization = `Bearer ${token}`;
    if (sessionId) headers['mcp-session-id'] = sessionId;
    const response = await fetch(url, {
      method: 'POST', headers, body: JSON.stringify(message),
    });
    return {
      status: response.status,
      sessionId: response.headers.get('mcp-session-id'),
      body: await response.json(),
    };
  };
  try {
    const initialize = { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} };
    assert.equal((await rpc(initialize, null, null)).status, 401);
    const init = await rpc(initialize);
    assert.equal(init.status, 200);
    const catalog = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, init.sessionId);
    const discoveryTool = catalog.body.result.tools.find((tool) => tool.name === 'machine.devices');
    assert.equal(discoveryTool.annotations.readOnlyHint, true);
    assert.equal(discoveryTool.annotations.destructiveHint, false);
    const discovery = await rpc({
      jsonrpc: '2.0', id: 3, method: 'tools/call',
      params: { name: 'machine.devices', arguments: {} },
    }, init.sessionId);
    assert.equal(discovery.status, 200);
    const result = discovery.body.result.structuredContent;
    assert.equal(result.selection, 'explicit_device_id');
    assert.equal(result.inventory, 'ready');
    assert.deepEqual(result.devices.map(({ device_id, route, route_eligibility }) =>
      [device_id, route, route_eligibility]), [
      ['dev_gateway', 'local', 'local'],
      ['dev_healthy', 'remote', 'eligible'],
      ['dev_offline', 'remote', 'ineligible'],
    ]);
    assert.equal(result.devices[1].health, 'healthy');
    assert.equal(result.devices[2].health, 'offline');
    assert.equal(result.devices[2].lifecycle, 'maintenance');
    assert.ok(!JSON.stringify(result).includes('private.example'));
    assert.ok(!JSON.stringify(result).includes(secret));
    assert.equal(remoteFetches, 0);
    const invalid = await rpc({
      jsonrpc: '2.0', id: 4, method: 'tools/call',
      params: { name: 'machine.devices', arguments: { device_id: 'dev_healthy' } },
    }, init.sessionId);
    assert.equal(invalid.body.error.code, -32602);
    assert.equal(remoteFetches, 0);
  } finally {
    await gateway.close();
  }
});

test('remote router rejects unsupported configured MCP protocol versions', () => {
  assert.throws(
    () =>
      new RemoteDeviceRouter({
        fetchImpl: async () => {
          throw new Error('must not fetch');
        },
        protocolVersion: '2099-01-01',
      }),
    /supported MCP protocol version/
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
  const registry = new DeviceRegistry({
    devices: [
      {
        device_id: 'dev_remote',
        lifecycle: 'active',
        health: 'healthy',
        capabilities: ['process.exec:trusted'],
        adapters: { 'commander-http': { health: 'offline', credential_state: 'valid' } },
      },
    ],
  });
  const router = new RemoteDeviceRouter({
    routes: { dev_remote: 'https://remote.tailnet.example' },
    fetchImpl: async () => {
      fetchCalls += 1;
      throw new Error('must not fetch');
    },
    deviceRegistry: registry,
  });
  await assert.rejects(
    () => router.forward('dev_remote', { jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    (err) =>
      err instanceof RemoteRouteError &&
      err.code === 'DEVICE_ROUTE_INELIGIBLE' &&
      err.eligibilityReason === 'adapter_offline'
  );
  assert.equal(fetchCalls, 0);
});

test('remote router forwards only when registry lifecycle, host and adapter state are eligible', async () => {
  const { DeviceRegistry } = await import('../../packages/policy/src/index.js');
  let call = 0;
  const registry = new DeviceRegistry({
    devices: [
      {
        device_id: 'dev_remote',
        lifecycle: 'active',
        health: 'degraded',
        capabilities: ['process.exec:trusted'],
        adapters: { 'commander-http': { health: 'healthy', credential_state: 'valid' } },
      },
    ],
  });
  const router = new RemoteDeviceRouter({
    routes: { dev_remote: 'https://remote.tailnet.example' },
    deviceRegistry: registry,
    fetchImpl: async () => {
      call += 1;
      if (call === 1)
        return jsonResponse(
          { jsonrpc: '2.0', id: 'route-init-dev_remote', result: {} },
          { sessionId: 's1' }
        );
      if (call === 2) return new Response(null, { status: 202 });
      return jsonResponse({ jsonrpc: '2.0', id: 2, result: { routed: true } });
    },
  });
  const result = await router.forward('dev_remote', {
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/list',
  });
  assert.equal(result.result.routed, true);
  assert.equal(call, 3);
});

test('remote router requires the device capability implied by the requested tool', async () => {
  const { DeviceRegistry } = await import('../../packages/policy/src/index.js');
  let fetchCalls = 0;
  const registry = new DeviceRegistry({
    devices: [
      {
        device_id: 'dev_remote',
        lifecycle: 'active',
        health: 'healthy',
        capabilities: ['process.exec:trusted'],
        adapters: { 'commander-http': { health: 'healthy', credential_state: 'valid' } },
      },
    ],
  });
  const router = new RemoteDeviceRouter({
    routes: { dev_remote: 'https://remote.tailnet.example' },
    fetchImpl: async () => {
      fetchCalls += 1;
      throw new Error('must not fetch');
    },
    deviceRegistry: registry,
  });
  await assert.rejects(
    () =>
      router.forward('dev_remote', {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'machine.screenshot', arguments: { device_id: 'dev_remote' } },
      }),
    (err) =>
      err instanceof RemoteRouteError &&
      err.code === 'DEVICE_ROUTE_INELIGIBLE' &&
      err.eligibilityReason === 'missing_capability'
  );
  assert.equal(fetchCalls, 0);
});

test('remote router fail-closes privileged forwarded actions before network dispatch', async () => {
  const { DeviceRegistry } = await import('../../packages/policy/src/index.js');
  const cases = [
    [
      'machine.workspace',
      { action: 'patch', root: '/srv/repo', path: 'a.txt', old_string: 'a', new_string: 'b' },
    ],
    ['machine.workspace', { action: 'snapshot', root: '/srv/repo' }],
    [
      'machine.workspace',
      { action: 'revert', root: '/srv/repo', snapshot_id: 'snap_00000000000000000000000000000000' },
    ],
    [
      'machine.service',
      { action: 'restart', scope: 'user', unit: 'commander.service', apply: true },
    ],
  ];

  for (const [name, args] of cases) {
    let fetchCalls = 0;
    const registry = new DeviceRegistry({
      devices: [
        {
          device_id: 'dev_remote',
          lifecycle: 'active',
          health: 'healthy',
          capabilities: ['process.exec:trusted'],
          adapters: { 'commander-http': { health: 'healthy', credential_state: 'valid' } },
        },
      ],
    });
    const router = new RemoteDeviceRouter({
      routes: { dev_remote: 'https://remote.tailnet.example' },
      fetchImpl: async () => {
        fetchCalls += 1;
        throw new Error('must not fetch');
      },
      deviceRegistry: registry,
    });
    await assert.rejects(
      () =>
        router.forward('dev_remote', {
          jsonrpc: '2.0',
          id: 30,
          method: 'tools/call',
          params: { name, arguments: { device_id: 'dev_remote', ...args } },
        }),
      (err) => err instanceof RemoteRouteError && err.code === 'DEVICE_ROUTE_INELIGIBLE',
      `${name}:${args.action}`
    );
    assert.equal(fetchCalls, 0, `${name}:${args.action} must fail before fetch`);
  }
});

test('remote router maps read/control forwarded actions to their minimum device capability', async () => {
  const { DeviceRegistry } = await import('../../packages/policy/src/index.js');
  const cases = [
    ['machine.run', { command: 'true' }, ['process.exec:trusted']],
    ['machine.task', { action: 'status', task_id: 'task_x' }, ['process.exec:trusted']],
    ['machine.job', { action: 'get', job_id: 'job_x' }, ['process.exec:trusted']],
    [
      'machine.lease',
      { action: 'get', resource_type: 'job', resource_id: 'job_x' },
      ['process.exec:trusted'],
    ],
    [
      'machine.workspace',
      { action: 'read', root: '/srv/repo', path: 'README.md' },
      ['fs.read:/srv/repo'],
    ],
    [
      'machine.service',
      { action: 'status', scope: 'user', unit: 'commander.service' },
      ['system.service:status:user:commander.service'],
    ],
    ['machine.screenshot', {}, ['screen.capture']],
  ];

  for (const [name, args, capabilities] of cases) {
    let call = 0;
    const registry = new DeviceRegistry({
      devices: [
        {
          device_id: 'dev_remote',
          lifecycle: 'active',
          health: 'healthy',
          capabilities,
          adapters: { 'commander-http': { health: 'healthy', credential_state: 'valid' } },
        },
      ],
    });
    const router = new RemoteDeviceRouter({
      routes: { dev_remote: 'https://remote.tailnet.example' },
      deviceRegistry: registry,
      fetchImpl: async () => {
        call += 1;
        if (call === 1)
          return jsonResponse(
            { jsonrpc: '2.0', id: 'route-init-dev_remote', result: {} },
            { sessionId: 's1' }
          );
        if (call === 2) return new Response(null, { status: 202 });
        return jsonResponse({ jsonrpc: '2.0', id: 31, result: { routed: true } });
      },
    });
    const result = await router.forward('dev_remote', {
      jsonrpc: '2.0',
      id: 31,
      method: 'tools/call',
      params: { name, arguments: { device_id: 'dev_remote', ...args } },
    });
    assert.equal(result.result.routed, true, name);
    assert.equal(call, 3, name);
  }
});

test('remote router denies every forwarded tool action when inventory grants no matching capability', async () => {
  const { DeviceRegistry } = await import('../../packages/policy/src/index.js');
  const calls = [
    ['machine.run', { command: 'true' }],
    ['machine.run', { execution_mode: 'shell', command: 'true' }],
    ...['run', 'start', 'status', 'cancel'].map((action) => [
      'machine.task',
      { action, task_id: 'task_x', cwd: '/srv/repo' },
    ]),
    ...['get', 'list', 'input', 'cancel'].map((action) => [
      'machine.job',
      { action, job_id: 'job_x', input: 'x' },
    ]),
    ...['get', 'acquire', 'renew', 'release'].map((action) => [
      'machine.lease',
      {
        action,
        resource_type: 'job',
        resource_id: 'job_x',
        owner_id: 'agent:x',
        lease_id: 'lease_x',
      },
    ]),
    ...[
      'identify',
      'claim',
      'renew',
      'assert',
      'release',
      'read',
      'list',
      'search',
      'patch',
      'snapshot',
      'revert',
    ].map((action) => ['machine.workspace', { action, root: '/srv/repo', path: 'README.md' }]),
    ...['status', 'start', 'stop', 'restart', 'enable', 'disable'].map((action) => [
      'machine.service',
      { action, scope: 'user', unit: 'commander.service' },
    ]),
    ['machine.screenshot', {}],
  ];

  for (const [name, args] of calls) {
    let fetchCalls = 0;
    const registry = new DeviceRegistry({
      devices: [
        {
          device_id: 'dev_remote',
          lifecycle: 'active',
          health: 'healthy',
          capabilities: [],
          adapters: { 'commander-http': { health: 'healthy', credential_state: 'valid' } },
        },
      ],
    });
    const router = new RemoteDeviceRouter({
      routes: { dev_remote: 'https://remote.tailnet.example' },
      fetchImpl: async () => {
        fetchCalls += 1;
        throw new Error('must not fetch');
      },
      deviceRegistry: registry,
    });
    await assert.rejects(
      () =>
        router.forward('dev_remote', {
          jsonrpc: '2.0',
          id: 34,
          method: 'tools/call',
          params: { name, arguments: { device_id: 'dev_remote', ...args } },
        }),
      (err) => err instanceof RemoteRouteError && err.code === 'DEVICE_ROUTE_INELIGIBLE',
      `${name}:${args.action || args.execution_mode || 'default'}`
    );
    assert.equal(fetchCalls, 0, `${name}:${args.action || 'default'}`);
  }
});

test('remote router capability preflight is action-sensitive for shell, workspace writes and services', async () => {
  const { DeviceRegistry } = await import('../../packages/policy/src/index.js');
  const cases = [
    ['machine.run', { execution_mode: 'shell', command: 'echo hi' }, ['process.exec:trusted']],
    [
      'machine.workspace',
      { action: 'patch', root: '/srv/repo', path: 'a.txt', old_string: 'a', new_string: 'b' },
      ['fs.read:/srv/repo'],
    ],
    [
      'machine.service',
      { action: 'restart', scope: 'user', unit: 'commander.service', apply: true },
      ['system.service:status:user:commander.service'],
    ],
  ];

  for (const [name, args, capabilities] of cases) {
    let fetchCalls = 0;
    const registry = new DeviceRegistry({
      devices: [
        {
          device_id: 'dev_remote',
          lifecycle: 'active',
          health: 'healthy',
          capabilities,
          adapters: { 'commander-http': { health: 'healthy', credential_state: 'valid' } },
        },
      ],
    });
    const router = new RemoteDeviceRouter({
      routes: { dev_remote: 'https://remote.tailnet.example' },
      fetchImpl: async () => {
        fetchCalls += 1;
        throw new Error('must not fetch');
      },
      deviceRegistry: registry,
    });
    await assert.rejects(
      () =>
        router.forward('dev_remote', {
          jsonrpc: '2.0',
          id: 32,
          method: 'tools/call',
          params: { name, arguments: { device_id: 'dev_remote', ...args } },
        }),
      (err) => err instanceof RemoteRouteError && err.code === 'DEVICE_ROUTE_INELIGIBLE',
      `${name}:${args.action || args.execution_mode}`
    );
    assert.equal(fetchCalls, 0);
  }
});

test('remote router accepts wildcard service inventory grants for matching actions only', async () => {
  const { DeviceRegistry } = await import('../../packages/policy/src/index.js');
  let call = 0;
  const registry = new DeviceRegistry({
    devices: [
      {
        device_id: 'dev_remote',
        lifecycle: 'active',
        health: 'healthy',
        capabilities: ['system.service:restart:user:commander-*'],
        adapters: { 'commander-http': { health: 'healthy', credential_state: 'valid' } },
      },
    ],
  });
  const router = new RemoteDeviceRouter({
    routes: { dev_remote: 'https://remote.tailnet.example' },
    deviceRegistry: registry,
    fetchImpl: async () => {
      call += 1;
      if (call === 1)
        return jsonResponse(
          { jsonrpc: '2.0', id: 'route-init-dev_remote', result: {} },
          { sessionId: 's1' }
        );
      if (call === 2) return new Response(null, { status: 202 });
      return jsonResponse({ jsonrpc: '2.0', id: 33, result: { routed: true } });
    },
  });
  const result = await router.forward('dev_remote', {
    jsonrpc: '2.0',
    id: 33,
    method: 'tools/call',
    params: {
      name: 'machine.service',
      arguments: {
        device_id: 'dev_remote',
        action: 'restart',
        scope: 'user',
        unit: 'commander-api.service',
        apply: true,
      },
    },
  });
  assert.equal(result.result.routed, true);
  assert.equal(call, 3);
});

test('forward abort uses constructor timeoutMs by default', async () => {
  const { delays, restore } = trackSetTimeoutDelays();
  try {
    let call = 0;
    const fakeFetch = async () => {
      call += 1;
      if (call === 1) {
        return jsonResponse(
          { jsonrpc: '2.0', id: 'route-init-dev_remote', result: {} },
          { sessionId: 'remote-session-1' }
        );
      }
      if (call === 2) return new Response(null, { status: 202 });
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
    assert.deepEqual(delays, [15_000, 15_000, 15_000]);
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
        return jsonResponse(
          { jsonrpc: '2.0', id: 'route-init-dev_remote', result: {} },
          { sessionId: 'remote-session-1' }
        );
      }
      if (call === 2) return new Response(null, { status: 202 });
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
      { timeoutMs: 40_000 }
    );
    assert.deepEqual(delays, [15_000, 15_000, 40_000]);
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
        return jsonResponse(
          { jsonrpc: '2.0', id: 'route-init-dev_remote', result: {} },
          { sessionId: 'remote-session-1' }
        );
      }
      if (call === 2) return new Response(null, { status: 202 });
      return jsonResponse({ jsonrpc: '2.0', id: 1, result: { routed: true } });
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
        id: 1,
        method: 'tools/call',
        params: { name: 'machine.screenshot', arguments: {} },
      },
      { timeoutMs: 40_000 }
    );
    assert.deepEqual(delays, [15_000, 15_000, 40_000]);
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
        return jsonResponse(
          { jsonrpc: '2.0', id: 'route-init-dev_remote', result: {} },
          { sessionId: 'stale-session' }
        );
      }
      if (call === 2) {
        return new Response(null, { status: 202 });
      }
      if (call === 3) {
        return jsonResponse(
          { jsonrpc: '2.0', id: 7, error: { code: -32001, message: 'gone' } },
          { status: 404 }
        );
      }
      if (call === 4) {
        return jsonResponse(
          { jsonrpc: '2.0', id: 'route-init-dev_remote', result: {} },
          { sessionId: 'fresh-session' }
        );
      }
      if (call === 5) {
        return new Response(null, { status: 202 });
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
      { timeoutMs: 40_000 }
    );
    assert.deepEqual(delays, [15_000, 15_000, 40_000, 15_000, 15_000, 40_000]);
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
    if (calls.length === 2) {
      return new Response(null, { status: 202 });
    }
    return new Response(
      JSON.stringify({ jsonrpc: '2.0', id: calls.at(-1).body.id, result: { routed: true } }),
      { status: 200, headers: { 'content-type': 'application/json' } }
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
  assert.equal(calls.length, 4);
  assert.equal(calls[0].body.method, 'initialize');
  assert.equal(calls[1].body.method, 'notifications/initialized');
  assert.equal(calls[2].body.id, 42);
  assert.equal(calls[0].headers.authorization, 'Bearer route-token-0123456789abcdef');
  assert.equal(calls[1].headers.authorization, 'Bearer route-token-0123456789abcdef');
  assert.equal(calls[1].headers['mcp-session-id'], 'remote-session-1');
  assert.equal(calls[2].headers['mcp-session-id'], 'remote-session-1');
  assert.equal(calls[3].headers['mcp-session-id'], 'remote-session-1');
  assert.equal(calls[2].url, 'https://remote.tailnet.example/mcp');
});

test('remote hop independently follows negotiated protocol version on subsequent calls', async () => {
  const calls = [];
  const router = new RemoteDeviceRouter({
    routes: { dev_remote: 'https://remote.tailnet.example' },
    fetchImpl: async (_url, options) => {
      const request = JSON.parse(options.body);
      calls.push({ request, headers: options.headers });
      if (request.method === 'initialize') {
        return jsonResponse({
          jsonrpc: '2.0', id: request.id,
          result: { protocolVersion: '2025-11-25', capabilities: {}, serverInfo: { name: 'remote', version: '1' } },
        }, { sessionId: 'remote-negotiated-session' });
      }
      if (request.method === 'notifications/initialized') {
        return new Response(null, { status: 202 });
      }
      return jsonResponse({ jsonrpc: '2.0', id: request.id, result: { routed: true } });
    },
  });
  for (const id of [21, 22]) {
    const result = await router.forward('dev_remote', {
      jsonrpc: '2.0', id, method: 'tools/call',
      params: { name: 'machine.run', arguments: { device_id: 'dev_remote', command: 'true' } },
    });
    assert.equal(result.result.routed, true);
  }
  assert.equal(calls.length, 4);
  assert.equal(calls[0].headers['mcp-protocol-version'], '2025-06-18');
  assert.equal(calls[1].request.method, 'notifications/initialized');
  for (const call of calls.slice(1)) {
    assert.equal(call.headers['mcp-protocol-version'], '2025-11-25');
    assert.equal(call.headers['mcp-session-id'], 'remote-negotiated-session');
  }
});

test('remote router rejects an initialize JSON-RPC error before forwarding execution', async () => {
  let requests = 0;
  const router = new RemoteDeviceRouter({
    routes: { dev_remote: 'https://remote.tailnet.example' },
    fetchImpl: async () => {
      requests += 1;
      return jsonResponse({ jsonrpc: '2.0', id: 'route-init-dev_remote', error: {
        code: -32600, message: 'unsupported version',
      } }, { sessionId: 'bad-session' });
    },
  });
  await assert.rejects(() => router.forward('dev_remote', {
    jsonrpc: '2.0', id: 10, method: 'tools/call',
    params: { name: 'machine.run', arguments: { device_id: 'dev_remote', command: 'true' } },
  }), (error) => error instanceof RemoteRouteError && error.code === 'REMOTE_PROTOCOL_ERROR');
  assert.equal(requests, 1);
});

test('remote router rejects an unsupported negotiated version before forwarding execution', async () => {
  let requests = 0;
  const router = new RemoteDeviceRouter({
    routes: { dev_remote: 'https://remote.tailnet.example' },
    fetchImpl: async () => {
      requests += 1;
      return jsonResponse(
        {
          jsonrpc: '2.0',
          id: 'route-init-dev_remote',
          result: { protocolVersion: '2099-01-01', capabilities: {} },
        },
        { sessionId: 'unsupported-session' }
      );
    },
  });
  await assert.rejects(
    () =>
      router.forward('dev_remote', {
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: {
          name: 'machine.run',
          arguments: { device_id: 'dev_remote', command: 'true' },
        },
      }),
    (error) => error instanceof RemoteRouteError && error.code === 'REMOTE_PROTOCOL_ERROR'
  );
  assert.equal(requests, 1);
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
      init.sessionId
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

test('gateway returns bounded device eligibility reason without attempting remote fetch', async () => {
  const { DeviceRegistry } = await import('../../packages/policy/src/index.js');
  let fetchCalls = 0;
  const remoteRouter = new RemoteDeviceRouter({
    routes: { dev_remote: 'https://remote.tailnet.example' },
    deviceRegistry: new DeviceRegistry({
      devices: [
        {
          device_id: 'dev_remote',
          lifecycle: 'active',
          health: 'healthy',
          capabilities: ['process.exec:trusted'],
          adapters: { 'commander-http': { health: 'offline', credential_state: 'valid' } },
        },
      ],
    }),
    fetchImpl: async () => {
      fetchCalls += 1;
      throw new Error('must not fetch');
    },
  });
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
    const routed = await post(
      listening.url,
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'machine.run', arguments: { device_id: 'dev_remote', command: 'true' } },
      },
      init.sessionId
    );
    assert.equal(routed.status, 200);
    assert.equal(routed.body.error.code, -32002);
    assert.equal(routed.body.error.data.code, 'DEVICE_ROUTE_INELIGIBLE');
    assert.match(routed.body.error.message, /adapter_offline/);
    assert.equal(fetchCalls, 0);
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
      init.sessionId
    );
    assert.equal(routed.status, 200);
    assert.equal(routed.body.error.code, -32007);
    assert.equal(routed.body.error.data.code, 'GATEWAY_AUTH_REQUIRED');
    assert.equal(forwarded.length, 0);
  } finally {
    await gateway.close();
  }
});

test('device routes accept HTTP on IPv6 loopback [::1] and still reject non-loopback IPv6 HTTP', () => {
  assert.deepEqual(
    parseDeviceRoutes('{"dev_v6":"http://[::1]:18791/","dev_v6_default":"http://[::1]"}'),
    {
      dev_v6: 'http://[::1]:18791',
      dev_v6_default: 'http://[::1]',
    },
  );
  const router = new RemoteDeviceRouter({
    routes: { dev_v6: 'http://[::1]:18791' },
    fetchImpl: async () => new Response('{}'),
  });
  assert.equal(router.routeFor('dev_v6'), 'http://[::1]:18791');
  assert.throws(
    () => parseDeviceRoutes('{"dev_remote_v6":"http://[2001:db8::1]:18791"}'),
    (err) => err instanceof RemoteRouteError && err.code === 'INVALID_ROUTE',
  );
});

test('remote router parses bounded text/event-stream responses and completes notifications/initialized', async () => {
  const seen = [];
  const router = new RemoteDeviceRouter({
    routes: { dev_sse: 'https://sse.remote.example' },
    fetchImpl: async (_url, options) => {
      const body = JSON.parse(options.body);
      seen.push({ method: body.method, headers: options.headers });
      if (body.method === 'initialize') {
        const sseInit = [
          ': keep-alive comment',
          'event: message',
          `data: ${JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-06-18', capabilities: {} } })}`,
          '',
          '',
        ].join('\r\n');
        return new Response(sseInit, {
          status: 200,
          headers: {
            'content-type': 'text/event-stream; charset=utf-8',
            'mcp-session-id': 'sse-session-1',
          },
        });
      }
      if (body.method === 'notifications/initialized') {
        return new Response(null, { status: 202 });
      }
      const sseReply = [
        'event: message',
        `data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/progress', params: { progress: 1 } })}`,
        '',
        'event: message',
        `data: ${JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { streamed: true } })}`,
        '',
      ].join('\n');
      return new Response(sseReply, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
      });
    },
  });
  const reply = await router.forward('dev_sse', {
    jsonrpc: '2.0',
    id: 88,
    method: 'tools/call',
    params: { name: 'machine.run', arguments: { device_id: 'dev_sse', command: 'true' } },
  });
  assert.deepEqual(reply, { jsonrpc: '2.0', id: 88, result: { streamed: true } });
  assert.deepEqual(
    seen.map((entry) => entry.method),
    ['initialize', 'notifications/initialized', 'tools/call']
  );
  assert.equal(seen[1].headers['mcp-session-id'], 'sse-session-1');
});

test('remote router rejects empty, malformed, and oversized text/event-stream responses', async () => {
  for (const [name, payload, maxResponseBytes, pattern] of [
    ['empty SSE', ': just a comment\n\n', 1024, /empty SSE/i],
    ['malformed SSE JSON', 'data: {not-json}\n\n', 1024, /invalid JSON/i],
    ['oversized SSE', `data: ${'x'.repeat(200)}\n\n`, 64, /maximum size/i],
    [
      'mismatched SSE id',
      `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: 999, result: { wrong: true } })}\n\n`,
      1024,
      /unexpected id/i,
    ],
  ]) {
    const router = new RemoteDeviceRouter({
      routes: { dev_sse: 'https://sse.remote.example' },
      maxResponseBytes,
      fetchImpl: async (_url, options) => {
        const body = JSON.parse(options.body);
        if (body.method === 'initialize') {
          return jsonResponse(
            { jsonrpc: '2.0', id: body.id, result: {} },
            { sessionId: 'sse-err-session' }
          );
        }
        if (body.method === 'notifications/initialized') {
          return new Response(null, { status: 202 });
        }
        return new Response(payload, {
          status: 200,
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    });
    await assert.rejects(
      () => router.forward('dev_sse', { jsonrpc: '2.0', id: 90, method: 'ping' }),
      (err) =>
        err instanceof RemoteRouteError &&
        err.code === 'REMOTE_PROTOCOL_ERROR' &&
        pattern.test(err.message),
      name
    );
  }
});

