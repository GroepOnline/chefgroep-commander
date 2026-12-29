import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import {
  createGateway,
  mcpBrowserOriginAllowed,
  parseAllowedOrigins,
  TRUSTED_WEB_CLIENT_ORIGINS,
} from '../../packages/gateway/src/server.mjs';
import { RemoteDeviceRouter } from '../../packages/gateway/src/remote-router.mjs';
import {
  createAppSurface,
  DEVICES_UI_URI,
  WORKSPACE_UI_URI,
} from '../../packages/gateway/src/app-surface.mjs';
import { packagePlugin } from '../../scripts/package-chatgpt-plugin.mjs';

const TOKEN = 'compat-test-token';

test('trusted web client origins allow Gemini WebApp, AI Studio, Claude, ChatGPT and validated custom HTTPS origins', () => {
  for (const origin of [
    'https://gemini.google.com',
    'https://aistudio.google.com',
    'https://claude.ai',
    'https://chatgpt.com',
    'https://chat.openai.com',
  ]) {
    assert.ok(TRUSTED_WEB_CLIENT_ORIGINS.includes(origin), origin);
    assert.equal(
      mcpBrowserOriginAllowed(origin, 'commander.example', { anonymousLoopback: false }),
      true
    );
  }
  assert.equal(
    mcpBrowserOriginAllowed('https://gemini.google.com.evil.example', 'commander.example', {
      anonymousLoopback: false,
    }),
    false
  );
  const custom = parseAllowedOrigins('https://agy.example, https://ide.example:8443');
  assert.deepEqual(custom, ['https://agy.example', 'https://ide.example:8443']);
  assert.equal(
    mcpBrowserOriginAllowed('https://agy.example', 'commander.example', {
      anonymousLoopback: false,
      allowedOrigins: custom,
    }),
    true
  );
  for (const bad of [
    'http://insecure.example',
    'https://user:pass@agy.example',
    'https://agy.example/path',
    'https://agy.example?q=1',
    '*',
  ]) {
    assert.throws(() => parseAllowedOrigins(bad), /origin/i);
  }
});

test('gateway reflects approved Gemini/Claude/custom CORS origins with Vary: Origin and negotiates 2025-03-26', async (t) => {
  const gw = createGateway({
    deviceId: 'dev-compat',
    bearerToken: TOKEN,
    allowedOrigins: ['https://custom-client.example'],
  });
  const { url } = await gw.listen();
  t.after(() => gw.close());

  for (const origin of [
    'https://gemini.google.com',
    'https://claude.ai',
    'https://custom-client.example',
  ]) {
    const preflight = await fetch(url, {
      method: 'OPTIONS',
      headers: { origin },
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('access-control-allow-origin'), origin);
    assert.equal(preflight.headers.get('vary'), 'Origin');
  }

  const initRes = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${TOKEN}`,
      origin: 'https://gemini.google.com',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'gemini-cli', version: '1.0.0' },
      },
    }),
  });
  assert.equal(initRes.status, 200);
  assert.equal(initRes.headers.get('mcp-protocol-version'), '2025-03-26');
  assert.equal(initRes.headers.get('access-control-allow-origin'), 'https://gemini.google.com');
  const body = await initRes.json();
  assert.equal(body.result.protocolVersion, '2025-03-26');
});

test('app UI exposes Antigravity entrypoints and MCP App devices resource with strict CSP', async (t) => {
  const gw = createGateway({
    deviceId: 'dev-agy',
    bearerToken: TOKEN,
    appUi: true,
  });
  const { url } = await gw.listen();
  t.after(() => gw.close());

  let sessionId;
  let seq = 0;
  async function rpc(method, params = {}) {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${TOKEN}`,
        ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++seq, method, params }),
    });
    sessionId ||= res.headers.get('mcp-session-id');
    return res.json();
  }

  await rpc('initialize', {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'antigravity', version: '2.0' },
  });

  const tools = (await rpc('tools/list')).result.tools;
  const devices = tools.find((item) => item.name === 'machine.devices');
  assert.equal(devices._meta.ui.resourceUri, DEVICES_UI_URI);
  assert.equal(devices._meta['ui/resourceUri'], DEVICES_UI_URI);
  assert.deepEqual(devices._meta['com.google.antigravity/ui'].entrypoints, [
    { type: 'aux_pane', title: 'Commander Devices' },
    { type: 'global', title: 'Commander Devices' },
  ]);

  const inspect = tools.find((item) => item.name === 'machine.workspace.inspect');
  assert.equal(inspect._meta['ui/resourceUri'], WORKSPACE_UI_URI);

  const resources = (await rpc('resources/list')).result.resources;
  assert.equal(resources[0].uri, WORKSPACE_UI_URI);
  assert.equal(resources[1].uri, DEVICES_UI_URI);

  const devUi = (await rpc('resources/read', { uri: DEVICES_UI_URI })).result.contents[0];
  assert.equal(devUi.mimeType, 'text/html;profile=mcp-app');
  assert.deepEqual(devUi._meta.ui.csp, { connectDomains: [], resourceDomains: [] });
  assert.match(devUi.text, /ui\/initialize/);
  assert.match(devUi.text, /machine\.devices/);
});

test('workspace MCP App widget handles ping, host theming, tool-input/cancelled, and serverTools capability', async (t) => {
  const html = createAppSurface({ bearerToken: TOKEN }).read(WORKSPACE_UI_URI).contents[0].text;
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const sent = [];
  const timers = new Map();
  const elements = new Map();
  const listeners = new Map();
  const styles = new Map();
  const docEl = {
    dataset: {},
    style: { setProperty: (k, v) => styles.set(k, v) },
  };
  const parent = { postMessage: (message) => sent.push(message) };
  const window = {
    parent,
    addEventListener: (name, fn) => listeners.set(name, fn),
    removeEventListener: (name) => listeners.delete(name),
  };
  const element = (id) => {
    if (!elements.has(id)) {
      elements.set(id, {
        textContent: '',
        dataset: {},
        hidden: id === 'workspace',
        disabled: id === 'refresh',
        addEventListener: (name, fn) => listeners.set(`${id}:${name}`, fn),
      });
    }
    return elements.get(id);
  };
  vm.runInNewContext(script, {
    window,
    document: { getElementById: element, documentElement: docEl, body: { scrollHeight: 240 } },
    setTimeout: (fn) => {
      const id = timers.size + 1;
      timers.set(id, fn);
      return id;
    },
    clearTimeout: (id) => timers.delete(id),
    console,
  });
  t.after(() => timers.clear());

  const message = (data) => listeners.get('message')({ source: parent, data });
  message({ jsonrpc: '2.0', id: 'host-ping-1', method: 'ping' });
  assert.deepEqual(JSON.parse(JSON.stringify(sent.at(-1))), {
    jsonrpc: '2.0',
    id: 'host-ping-1',
    result: {},
  });

  message({
    jsonrpc: '2.0',
    id: sent[0].id,
    result: {
      protocolVersion: '2026-01-26',
      hostCapabilities: {},
      hostContext: {
        theme: 'dark',
        styles: { variables: { '--color-background-primary': '#111111' } },
      },
    },
  });
  await new Promise((r) => setImmediate(r));
  assert.equal(docEl.dataset.theme, 'dark');
  assert.equal(styles.get('--color-background-primary'), '#111111');

  message({ jsonrpc: '2.0', method: 'ui/notifications/tool-input', params: {} });
  assert.match(element('status').textContent, /Inspecting/);
  message({ jsonrpc: '2.0', method: 'ui/notifications/tool-cancelled', params: {} });
  assert.match(element('status').textContent, /cancelled/i);
  message({
    jsonrpc: '2.0',
    method: 'ui/notifications/host-context-changed',
    params: { theme: 'light' },
  });
  assert.equal(docEl.dataset.theme, 'light');
  assert.equal(element('refresh').disabled, true);
});

test('gateway bounds mcpSessions by TTL and max capacity (GA-04)', async (t) => {
  let clock = 1_000_000;
  const gw = createGateway({
    deviceId: 'dev-ttl',
    bearerToken: TOKEN,
    mcpSessionTtlMs: 1_000,
    maxMcpSessions: 2,
    now: () => clock,
  });
  const { url } = await gw.listen();
  t.after(() => gw.close());

  async function init() {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 't', version: '1' },
        },
      }),
    });
    return res.headers.get('mcp-session-id');
  }

  const s1 = await init();
  const s2 = await init();
  assert.equal(gw.sessionCount(), 2);
  const s3 = await init();
  assert.equal(gw.sessionCount(), 2);

  // s1 was evicted by maxMcpSessions cap
  const evicted = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${TOKEN}`,
      'mcp-session-id': s1,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }),
  });
  assert.equal(evicted.status, 404);

  // Advance clock past TTL; s2 and s3 expire
  clock += 2_000;
  const expired = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${TOKEN}`,
      'mcp-session-id': s3,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 3, method: 'ping' }),
  });
  assert.equal(expired.status, 404);
  assert.ok(s2);
});

test('gateway evicts LRU idle sessions after POST/GET activity and closes bound SSE streams', async (t) => {
  let clock = 2_000_000;
  const gw = createGateway({
    deviceId: 'dev-lru-sse',
    bearerToken: TOKEN,
    mcpSessionTtlMs: 1_000,
    maxMcpSessions: 2,
    now: () => clock,
  });
  const { url } = await gw.listen();
  t.after(() => gw.close());

  async function initSession() {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'lru-test', version: '1' },
        },
      }),
    });
    assert.equal(res.status, 200);
    return res.headers.get('mcp-session-id');
  }

  async function pingSession(sessionId, id = 2) {
    return fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${TOKEN}`,
        'mcp-session-id': sessionId,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method: 'ping' }),
    });
  }

  async function openSse(sessionId) {
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        accept: 'text/event-stream',
        authorization: `Bearer ${TOKEN}`,
        'mcp-session-id': sessionId,
      },
    });
    assert.equal(res.status, 200);
    const reader = res.body.getReader();
    const first = await reader.read();
    assert.equal(first.done, false);
    assert.equal(Buffer.from(first.value).toString('utf8'), ': connected\n\n');
    let pending = null;
    const readNext = () => {
      if (!pending) {
        pending = reader.read().then(
          (chunk) => {
            pending = null;
            return chunk;
          },
          () => {
            pending = null;
            return { done: true };
          }
        );
      }
      return pending;
    };
    return {
      async expectOpen(waitMs = 60) {
        const state = await Promise.race([
          readNext().then((chunk) => (chunk.done ? 'closed' : 'data')),
          new Promise((resolve) => setTimeout(() => resolve('open'), waitMs)),
        ]);
        assert.equal(state, 'open');
      },
      async expectClosed(timeoutMs = 1_000) {
        const state = await Promise.race([
          readNext().then((chunk) => (chunk.done ? 'closed' : 'data')),
          new Promise((resolve) => setTimeout(() => resolve('timeout'), timeoutMs)),
        ]);
        assert.equal(state, 'closed');
      },
    };
  }

  // 1. POST /mcp activity refreshes LRU order; capacity eviction closes idle session's SSE stream.
  const s1 = await initSession();
  const s2 = await initSession();
  const s1Stream = await openSse(s1);
  const s2Stream = await openSse(s2);
  clock += 100;
  assert.equal((await pingSession(s1, 10)).status, 200);

  const s3 = await initSession();
  assert.equal(gw.sessionCount(), 2);
  await s2Stream.expectClosed();
  await s1Stream.expectOpen();
  assert.equal((await pingSession(s2, 11)).status, 404);
  assert.equal((await pingSession(s1, 12)).status, 200);

  // 2. GET /mcp activity refreshes LRU order; capacity eviction closes the other idle session.
  const s3Stream = await openSse(s3);
  clock += 100;
  const s1SecondStream = await openSse(s1);
  const s4 = await initSession();
  assert.equal(gw.sessionCount(), 2);
  await s3Stream.expectClosed();
  await s1Stream.expectOpen();
  await s1SecondStream.expectOpen();
  assert.equal((await pingSession(s3, 13)).status, 404);
  assert.equal((await pingSession(s1, 14)).status, 200);

  // 3. DELETE /mcp returns 204 and closes all bound SSE streams for that session.
  const delRes = await fetch(url, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${TOKEN}`, 'mcp-session-id': s1 },
  });
  assert.equal(delRes.status, 204);
  await s1Stream.expectClosed();
  await s1SecondStream.expectClosed();
  assert.equal(gw.sessionCount(), 1);

  // 4. Lazy TTL expiry in resolveOwnedSession() returns 404 and closes bound SSE stream.
  const s4Stream = await openSse(s4);
  clock += 1_500;
  assert.equal((await pingSession(s4, 15)).status, 404);
  await s4Stream.expectClosed();
  assert.equal(gw.sessionCount(), 0);

  // 5. Batch TTL pruning in pruneMcpSessions() on initialize closes expired session's SSE stream.
  const s5 = await initSession();
  const s5Stream = await openSse(s5);
  clock += 1_500;
  const s6 = await initSession();
  assert.ok(s6);
  await s5Stream.expectClosed();
  assert.equal(gw.sessionCount(), 1);
});

test('sessionless loopback GET /mcp stream stays open across named session eviction and DELETE', async (t) => {
  let clock = 3_000_000;
  const gw = createGateway({
    deviceId: 'dev-loopback-sse',
    host: '127.0.0.1',
    mcpSessionTtlMs: 1_000,
    maxMcpSessions: 2,
    now: () => clock,
  });
  const { url } = await gw.listen();
  t.after(() => gw.close());

  async function initSession() {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'loopback-test', version: '1' },
        },
      }),
    });
    assert.equal(res.status, 200);
    return res.headers.get('mcp-session-id');
  }

  const probeRes = await fetch(url, {
    method: 'GET',
    headers: { accept: 'text/event-stream' },
  });
  assert.equal(probeRes.status, 200);
  const probeReader = probeRes.body.getReader();
  const first = await probeReader.read();
  assert.equal(first.done, false);
  assert.equal(Buffer.from(first.value).toString('utf8'), ': connected\n\n');
  let pending = null;
  const readNext = () => {
    if (!pending) {
      pending = probeReader.read().then(
        (chunk) => {
          pending = null;
          return chunk;
        },
        () => {
          pending = null;
          return { done: true };
        }
      );
    }
    return pending;
  };
  const expectProbeOpen = async () => {
    const state = await Promise.race([
      readNext().then((chunk) => (chunk.done ? 'closed' : 'data')),
      new Promise((resolve) => setTimeout(() => resolve('open'), 60)),
    ]);
    assert.equal(state, 'open');
  };

  // Trigger capacity eviction
  const s1 = await initSession();
  const s2 = await initSession();
  const s3 = await initSession();
  assert.ok(s1 && s2 && s3);
  assert.equal(gw.sessionCount(), 2);
  const evictedRes = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'mcp-session-id': s1 },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }),
  });
  assert.equal(evictedRes.status, 404);
  await expectProbeOpen();

  // Trigger DELETE /mcp
  const delRes = await fetch(url, {
    method: 'DELETE',
    headers: { 'mcp-session-id': s2 },
  });
  assert.equal(delRes.status, 204);
  await expectProbeOpen();

  // Trigger TTL pruning on initialize
  clock += 1_500;
  const s4 = await initSession();
  assert.ok(s4);
  await expectProbeOpen();
});

test('per-session SSE index cleans up only evicted sessions across client closes and batch pruning', async (t) => {
  let clock = 4_000_000;
  const gw = createGateway({
    deviceId: 'dev-sse-index',
    bearerToken: TOKEN,
    mcpSessionTtlMs: 1_000,
    maxMcpSessions: 4,
    now: () => clock,
  });
  const { url } = await gw.listen();
  t.after(() => gw.close());

  async function initSession() {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'sse-index-test', version: '1' },
        },
      }),
    });
    assert.equal(res.status, 200);
    return res.headers.get('mcp-session-id');
  }

  async function pingSession(sessionId, id) {
    return fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${TOKEN}`,
        'mcp-session-id': sessionId,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id, method: 'ping' }),
    });
  }

  async function openSse(sessionId) {
    const controller = new AbortController();
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        accept: 'text/event-stream',
        authorization: `Bearer ${TOKEN}`,
        'mcp-session-id': sessionId,
      },
      signal: controller.signal,
    });
    assert.equal(res.status, 200);
    const reader = res.body.getReader();
    const first = await reader.read();
    assert.equal(first.done, false);
    assert.equal(Buffer.from(first.value).toString('utf8'), ': connected\n\n');
    let pending = null;
    const readNext = () => {
      if (!pending) {
        pending = reader.read().then(
          (chunk) => {
            pending = null;
            return chunk;
          },
          () => {
            pending = null;
            return { done: true };
          }
        );
      }
      return pending;
    };
    return {
      async closeClient() {
        controller.abort();
        await reader.cancel().catch(() => undefined);
      },
      async expectOpen(waitMs = 60) {
        const state = await Promise.race([
          readNext().then((chunk) => (chunk.done ? 'closed' : 'data')),
          new Promise((resolve) => setTimeout(() => resolve('open'), waitMs)),
        ]);
        assert.equal(state, 'open');
      },
      async expectClosed(timeoutMs = 1_000) {
        const state = await Promise.race([
          readNext().then((chunk) => (chunk.done ? 'closed' : 'data')),
          new Promise((resolve) => setTimeout(() => resolve('timeout'), timeoutMs)),
        ]);
        assert.equal(state, 'closed');
      },
    };
  }

  // Create 4 sessions: s1 has 2 streams, s2 has 1 stream, s3 has 2 streams, s4 has 0 streams.
  const s1 = await initSession();
  const s2 = await initSession();
  const s3 = await initSession();
  const s4 = await initSession();
  assert.equal(gw.sessionCount(), 4);

  const s1StreamA = await openSse(s1);
  const s1StreamB = await openSse(s1);
  const s2Stream = await openSse(s2);
  const s3StreamA = await openSse(s3);
  const s3StreamB = await openSse(s3);

  // Client-close one stream of s1 (leaving s1StreamB tracked) and the only stream of s2.
  await s1StreamA.closeClient();
  await s2Stream.closeClient();

  // Keep s3 active across TTL boundary while s1, s2, and s4 expire.
  clock += 600;
  assert.equal((await pingSession(s3, 10)).status, 200);
  clock += 600;

  // Trigger batch TTL pruning via initialize: s1, s2, s4 are evicted; s3 survives with both streams.
  const s5 = await initSession();
  assert.ok(s5);
  assert.equal(gw.sessionCount(), 2);
  await s1StreamB.expectClosed();
  await s3StreamA.expectOpen();
  await s3StreamB.expectOpen();
  assert.equal((await pingSession(s1, 11)).status, 404);
  assert.equal((await pingSession(s2, 12)).status, 404);
  assert.equal((await pingSession(s4, 13)).status, 404);
  assert.equal((await pingSession(s3, 14)).status, 200);

  // Deleting s3 closes both of its remaining indexed streams.
  const delRes = await fetch(url, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${TOKEN}`, 'mcp-session-id': s3 },
  });
  assert.equal(delRes.status, 204);
  await s3StreamA.expectClosed();
  await s3StreamB.expectClosed();
  assert.equal(gw.sessionCount(), 1);
});

test('2025-03-26 streamable HTTP accepts JSON-RPC batches without dropping requests', async (t) => {
  const gw = createGateway({
    deviceId: 'dev-batch',
    bearerToken: TOKEN,
  });
  const { url } = await gw.listen();
  t.after(() => gw.close());

  const initBatch = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${TOKEN}`,
    },
    body: JSON.stringify([
      {
        jsonrpc: '2.0',
        id: 'init',
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'batch-client', version: '1' },
        },
      },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
    ]),
  });
  assert.equal(initBatch.status, 200);
  const sessionId = initBatch.headers.get('mcp-session-id');
  assert.ok(sessionId);
  const initReplies = await initBatch.json();
  assert.equal(Array.isArray(initReplies), true);
  assert.equal(initReplies.length, 1);
  assert.equal(initReplies[0].id, 'init');
  assert.equal(initReplies[0].result.protocolVersion, '2025-03-26');

  const rpcBatch = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${TOKEN}`,
      'mcp-session-id': sessionId,
      'mcp-protocol-version': '2025-03-26',
    },
    body: JSON.stringify([
      { jsonrpc: '2.0', id: 'ping', method: 'ping' },
      { jsonrpc: '2.0', id: 'tools', method: 'tools/list' },
    ]),
  });
  assert.equal(rpcBatch.status, 200);
  const replies = await rpcBatch.json();
  assert.deepEqual(
    replies.map((reply) => reply.id),
    ['ping', 'tools']
  );
  assert.ok(Array.isArray(replies[1].result.tools));

  const notificationOnly = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${TOKEN}`,
      'mcp-session-id': sessionId,
      'mcp-protocol-version': '2025-03-26',
    },
    body: JSON.stringify([{ jsonrpc: '2.0', method: 'notifications/initialized' }]),
  });
  assert.equal(notificationOnly.status, 202);
  assert.equal(await notificationOnly.text(), '');

  const modernInit = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${TOKEN}`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 'modern-init',
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'modern-client', version: '1' },
      },
    }),
  });
  const modernSession = modernInit.headers.get('mcp-session-id');
  const modernBatch = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${TOKEN}`,
      'mcp-session-id': modernSession,
      'mcp-protocol-version': '2025-06-18',
    },
    body: JSON.stringify([{ jsonrpc: '2.0', id: 'ping', method: 'ping' }]),
  });
  assert.equal(modernBatch.status, 400);
  assert.match((await modernBatch.json()).error.message, /requires MCP 2025-03-26/);
});

test('RemoteDeviceRouter enforces redirect: error and bounded response size (GA-03)', async () => {
  let seenInit = null;
  const router = new RemoteDeviceRouter({
    routes: { 'dev-r': 'http://127.0.0.1:19999' },
    maxResponseBytes: 64,
    fetchImpl: async (_url, init) => {
      seenInit = init;
      return new Response('x'.repeat(200), {
        status: 200,
        headers: { 'content-type': 'application/json', 'mcp-session-id': 'sid-1' },
      });
    },
  });
  await assert.rejects(
    () => router.forward('dev-r', { jsonrpc: '2.0', id: 1, method: 'ping' }),
    /maximum size/i
  );
  assert.equal(seenInit.redirect, 'error');
});

test('plugin packager emits Antigravity/Gemini mcp_config.json without secrets', (t) => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-agy-pkg-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const output = path.join(parent, 'plugin');
  packagePlugin({ mcpUrl: 'https://commander.example/mcp', output });
  const agyConfig = JSON.parse(fs.readFileSync(path.join(output, 'mcp_config.json'), 'utf8'));
  assert.deepEqual(agyConfig, {
    mcpServers: {
      commander: {
        serverUrl: 'https://commander.example/mcp',
      },
    },
  });
});
