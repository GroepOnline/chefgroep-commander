import assert from 'node:assert/strict';
import test from 'node:test';
import { RemoteDeviceRouter, RemoteRouteError } from '../../packages/gateway/src/remote-router.mjs';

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
