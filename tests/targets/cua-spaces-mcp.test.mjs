import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  CuaComputerExtension,
  CuaSpacesMcpClient,
  CuaSpacesMcpError,
  createCuaSpacesMcpClient,
} from '../../packages/computer/src/index.js';

const URL = 'https://cua-internal.example/mcp';
const TOKEN = 'operator-owned-test-token-not-real';

function respond(body, session = null, status = 200) {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: {
      ...(body === null ? {} : { 'Content-Type': 'application/json' }),
      ...(session ? { 'Mcp-Session-Id': session } : {}),
    },
  });
}

function server({ toolNames = ['get_window_state', 'get_desktop_state', 'click', 'type_text', 'verify_state'] } = {}) {
  const log = [];
  let responseHook = null;
  return {
    log,
    setResponseHook(next) { responseHook = next; },
    async fetch(url, init) {
      log.push({ url, method: init.method, headers: init.headers, redirect: init.redirect, body: init.body });
      if (responseHook) {
        const alt = await responseHook(url, init);
        if (alt) return alt;
      }
      if (init.method === 'DELETE') return respond(null, null, 204);
      const message = JSON.parse(init.body);
      if (message.method === 'notifications/initialized') return respond(null, null, 202);
      if (message.method === 'initialize') {
        return respond({
          jsonrpc: '2.0', id: message.id,
          result: {
            protocolVersion: '2025-06-18', serverInfo: { name: 'cua-driver', version: '0.28.0' },
            capabilities: { tools: {} },
          },
        }, 'mcp-space-1');
      }
      if (message.method === 'tools/list') {
        return respond({ jsonrpc: '2.0', id: message.id,
          result: { tools: toolNames.map((name) => ({ name })) } });
      }
      if (message.method === 'tools/call') {
        const { name } = message.params;
        const result = name === 'get_window_state' ? {
          isError: false, structuredContent: {
            ok: true, pid: message.params.arguments.pid,
            window_id: message.params.arguments.window_id,
            snapshot_id: 's00002a', elements: [{ element_token: 's00002a:11' }],
          },
        } : name === 'verify_state' ? {
          isError: false, structuredContent: { status: 'satisfied', stable: true },
        } : {
          isError: false, structuredContent: { ok: true, status: 'applied' },
        };
        return respond({ jsonrpc: '2.0', id: message.id, result });
      }
      throw new Error('Unexpected method');
    },
  };
}
function client(api, options = {}) {
  return new CuaSpacesMcpClient({
    url: URL, approvedHosts: ['cua-internal.example'], token: TOKEN,
    fetchImpl: api.fetch.bind(api), ...options,
  });
}

test('CUA Spaces transport requires explicit origin/approval/bearer and rejects URL injection', () => {
  const api = server();
  for (const url of [
    'http://cua-internal.example/mcp',
    'https://cua-internal.example/other',
    'https://operator:password@cua-internal.example/mcp',
    'https://cua-internal.example/mcp?token=leak',
    'https://cua-internal.example.evil.invalid/mcp',
  ]) {
    assert.throws(() => client(api, { url }), CuaSpacesMcpError);
  }
  assert.throws(() => new CuaSpacesMcpClient({ url: URL, token: TOKEN, fetchImpl: api.fetch.bind(api) }), CuaSpacesMcpError);
  assert.throws(() => client(api, { token: 'short' }), CuaSpacesMcpError);
  // Bare hostname allowlist must not authorize arbitrary non-default ports.
  assert.throws(() => client(api, { url: 'https://cua-internal.example:8443/mcp' }), CuaSpacesMcpError);
  // Explicit host:port in the allowlist is required for non-default ports.
  assert.doesNotThrow(() => new CuaSpacesMcpClient({
    url: 'https://cua-internal.example:8443/mcp',
    approvedHosts: ['cua-internal.example:8443'],
    token: TOKEN, fetchImpl: api.fetch.bind(api),
  }));
  // Default HTTPS port remains authorized by bare hostname.
  assert.doesNotThrow(() => client(api, { url: 'https://cua-internal.example:443/mcp' }));
  // An explicit default-port entry names the same endpoint: the URL parser drops
  // ':443', so 'host:443' must still approve both the bare and explicit form.
  for (const approved of [['cua-internal.example:443']]) {
    assert.doesNotThrow(() => new CuaSpacesMcpClient({
      url: 'https://cua-internal.example/mcp', approvedHosts: approved,
      token: TOKEN, fetchImpl: api.fetch.bind(api),
    }));
    assert.doesNotThrow(() => new CuaSpacesMcpClient({
      url: 'https://cua-internal.example:443/mcp', approvedHosts: approved,
      token: TOKEN, fetchImpl: api.fetch.bind(api),
    }));
    // A default-port entry must not widen to other ports.
    assert.throws(() => new CuaSpacesMcpClient({
      url: 'https://cua-internal.example:8443/mcp', approvedHosts: approved,
      token: TOKEN, fetchImpl: api.fetch.bind(api),
    }), CuaSpacesMcpError);
  }
  assert.equal(api.log.length, 0);
});

test('CUA Spaces authenticated MCP initializes, lists capabilities, sends bounded tool, and closes', async () => {
  const api = server();
  const c = client(api);
  await assert.rejects(c.callTool({ name: 'get_desktop_state' }), CuaSpacesMcpError);
  const ready = await c.connect();
  assert.equal(ready.ready, true);
  assert.equal(ready.driver, 'cua-driver');
  const result = await c.callTool({ name: 'get_desktop_state', arguments: { display_id: 'primary' } });
  assert.equal(result.structuredContent.ok, true);
  await assert.rejects(c.callTool({ name: 'run_script', arguments: { script: 'unsafe' } }), CuaSpacesMcpError);
  assert.deepEqual(api.log.map((item) => item.method), ['POST', 'POST', 'POST', 'POST']);
  assert.deepEqual(api.log.map((item) => JSON.parse(item.body).method),
    ['initialize', 'notifications/initialized', 'tools/list', 'tools/call']);
  assert.equal(JSON.parse(api.log[1].body).id, undefined, 'initialized is a notification');
  assert.ok(api.log.every((item) => item.headers.Authorization === 'Bearer ' + TOKEN));
  assert.ok(api.log.every((item) => item.redirect === 'error'));
  assert.equal(api.log[0].headers['Mcp-Session-Id'], undefined);
  assert.equal(api.log[1].headers['Mcp-Session-Id'], 'mcp-space-1');
  assert.equal(api.log[2].headers['Mcp-Session-Id'], 'mcp-space-1');
  assert.equal(api.log[3].headers['Mcp-Session-Id'], 'mcp-space-1');
  assert.ok(!JSON.stringify(ready).includes(TOKEN));
  assert.ok(!JSON.stringify(result).includes(TOKEN));
  assert.deepEqual(await c.close(), { closed: true });
  assert.equal(api.log.at(-1).method, 'DELETE');
  assert.equal(api.log.at(-1).headers['Mcp-Session-Id'], 'mcp-space-1');
  await assert.rejects(c.callTool({ name: 'click', arguments: {} }), CuaSpacesMcpError);
});

test('CUA Spaces preserves an allocated session for explicit cleanup after failed initialization', async () => {
  const api = server();
  api.setResponseHook((url, init) => {
    if (init.method !== 'POST') return null;
    const body = JSON.parse(init.body);
    return body.method === 'notifications/initialized'
      ? respond({ error: 'not admitted' }, null, 500)
      : null;
  });
  const c = client(api);
  await assert.rejects(c.connect(), CuaSpacesMcpError);
  await assert.rejects(c.connect(), /closing an unverified session/);
  assert.deepEqual(await c.close(), { closed: true });
  assert.equal(api.log.filter((item) => item.method === 'DELETE').length, 1);
  assert.equal(api.log.at(-1).headers['Mcp-Session-Id'], 'mcp-space-1');
});

test('CUA Spaces releases a known session after a failed tool without replaying input', async () => {
  const api = server();
  const c = client(api);
  await c.connect();
  api.setResponseHook((url, init) => {
    if (init.method !== 'POST') return null;
    const body = JSON.parse(init.body);
    return body.method === 'tools/call'
      ? respond({ jsonrpc: '2.0', id: body.id, error: { code: -32000, message: 'tool denied' } })
      : null;
  });
  await assert.rejects(c.callTool({ name: 'click', arguments: { pid: 12, window_id: 13 } }), CuaSpacesMcpError);
  const before = api.log.length;
  await assert.rejects(c.callTool({ name: 'click', arguments: { pid: 12, window_id: 13 } }), CuaSpacesMcpError);
  assert.equal(api.log.length, before, 'a failed input is never replayed');
  assert.deepEqual(await c.close(), { closed: true });
  assert.equal(api.log.filter((item) => item.method === 'DELETE').length, 1);
  assert.equal(api.log.at(-1).headers['Mcp-Session-Id'], 'mcp-space-1');
});

test('CUA Spaces preserves a minted initialize session even when JSON-RPC identity is malformed', async () => {
  const api = server();
  api.setResponseHook((url, init) => {
    if (init.method !== 'POST') return null;
    const body = JSON.parse(init.body);
    return body.method === 'initialize'
      ? respond({ jsonrpc: '2.0', id: body.id, result: { serverInfo: { name: 'wrong-driver' } } }, 'mcp-space-1')
      : null;
  });
  const c = client(api);
  await assert.rejects(c.connect(), CuaSpacesMcpError);
  await assert.rejects(c.connect(), /closing an unverified session/);
  assert.deepEqual(await c.close(), { closed: true });
  assert.equal(api.log.filter((item) => item.method === 'DELETE').length, 1);
  assert.equal(api.log.at(-1).headers['Mcp-Session-Id'], 'mcp-space-1');
});

test('CUA Spaces cleanup DELETE carries the negotiated protocol version after failed attestation', async () => {
  const api = server();
  api.setResponseHook((url, init) => {
    if (init.method !== 'POST') return null;
    const body = JSON.parse(init.body);
    // Server negotiates 2025-06-18 and mints a session but fails attestation on
    // serverInfo. The retained cleanup DELETE must still present the negotiated
    // MCP-Protocol-Version or a strict server answers 400 and cleanup wedges.
    return body.method === 'initialize'
      ? respond({ jsonrpc: '2.0', id: body.id, result: {
        protocolVersion: '2025-06-18', serverInfo: { name: 'wrong-driver' },
        capabilities: { tools: {} },
      } }, 'mcp-space-1')
      : null;
  });
  const c = client(api);
  await assert.rejects(c.connect(), CuaSpacesMcpError);
  assert.deepEqual(await c.close(), { closed: true });
  const deletes = api.log.filter((item) => item.method === 'DELETE');
  assert.equal(deletes.length, 1);
  assert.equal(deletes[0].headers['Mcp-Session-Id'], 'mcp-space-1');
  assert.equal(deletes[0].headers['MCP-Protocol-Version'], '2025-06-18');
});

test('CUA Spaces retains known session when DELETE outcome is unverified and allows explicit retry', async () => {
  const api = server();
  const c = client(api);
  await c.connect();
  let failOnce = true;
  api.setResponseHook((url, init) => {
    if (init.method === 'DELETE' && failOnce) {
      failOnce = false;
      return respond({ error: 'transient' }, null, 500);
    }
    return null;
  });
  await assert.rejects(c.close(), /end-session could not be verified/);
  await assert.rejects(c.connect(), /closing an unverified session/);
  assert.deepEqual(await c.close(), { closed: true });
  assert.deepEqual(await c.close(), { closed: true, alreadyClosed: true });
  const deletes = api.log.filter((item) => item.method === 'DELETE');
  assert.equal(deletes.length, 2, 'do not blindly replay any input, only explicit idempotent DELETE');
  assert.ok(deletes.every((item) => item.headers['Mcp-Session-Id'] === 'mcp-space-1'));
});

test('CUA Spaces refuses spoofed server identity or missing actual required driver capability', async () => {
  const missing = server({ toolNames: ['get_window_state', 'click'] });
  await assert.rejects(client(missing).connect(), CuaSpacesMcpError);
  const fake = server();
  fake.setResponseHook((url, init) => {
    const body = JSON.parse(init.body);
    return body.method === 'initialize'
      ? respond({ jsonrpc: '2.0', id: body.id, result: {
        protocolVersion: '2025-06-18', capabilities: { tools: {} },
        serverInfo: { name: 'not-cua-driver' },
      } }, 'mcp-fake')
      : null;
  });
  await assert.rejects(client(fake).connect(), CuaSpacesMcpError);
  assert.equal(fake.log.length, 1, 'not a genuine Driver: no tools/list request');
});

test('CUA Spaces dropped MCP session or token invalidates execution without automatic action replay', async () => {
  const api = server();
  const c = client(api);
  await c.connect();
  const prior = api.log.length;
  api.setResponseHook((url, init) => respond({ error: 'expired' }, null, 404));
  await assert.rejects(c.callTool({ name: 'click', arguments: {
    target: { kind: 'window', pid: 12, window_id: 13 }, element_token: 's00002a:11',
  } }), (error) => error instanceof CuaSpacesMcpError && error.code === 'CUA_SPACES_SESSION_EXPIRED');
  assert.equal(api.log.length, prior + 1);
  await assert.rejects(c.callTool({ name: 'click', arguments: {} }), CuaSpacesMcpError);
  assert.equal(api.log.length, prior + 1, 'action was not automatically replayed');
  api.setResponseHook(null);
  await c.connect();
  assert.equal(api.log.at(-2).method, 'POST');
});

test('CUA Spaces rejects JSON-RPC response id mismatch, redirection and oversized response', async () => {
  const api = server();
  const c = client(api);
  await c.connect();
  api.setResponseHook((url, init) => {
    const msg = JSON.parse(init.body);
    return respond({ jsonrpc: '2.0', id: msg.id + 1, result: {} });
  });
  await assert.rejects(c.callTool({ name: 'get_desktop_state' }), CuaSpacesMcpError);
  assert.equal(api.log.at(-1).redirect, 'error');

  const oversized = server();
  const other = client(oversized, { maxResponseBytes: 1024 });
  oversized.setResponseHook((url, init) => {
    const msg = JSON.parse(init.body);
    if (msg.method === 'initialize') return null;
    if (msg.method === 'tools/list') return respond({
      jsonrpc: '2.0', id: msg.id, result: { tools: [
        ...['get_window_state', 'get_desktop_state', 'click', 'type_text', 'verify_state']
          .map((name) => ({ name })), { pad: 'x'.repeat(5 * 1024 * 1024) },
      ] },
    });
    return null;
  });
  await assert.rejects(other.connect(), CuaSpacesMcpError);
});

test('CUA Spaces accepts the documented Streamable HTTP SSE response shape once per POST', async () => {
  const api = server();
  // MCP Streamable HTTP may answer any POST with text/event-stream. The JSON
  // document may be one data field or split across several data lines that
  // concatenate with newlines before decoding; exercise both variants.
  const sse = (message, session = null, split = false) => {
    let payload = JSON.stringify(message);
    if (split) {
      // SSE data lines may only split at a top-level boundary, never inside a
      // string literal; exercise the documented form used by conforming servers.
      const cut = payload.indexOf(',"serverInfo"');
      payload = `data: ${payload.slice(0, cut)}\ndata: ${payload.slice(cut)}\n`;
    } else {
      payload = `event: message\ndata: ${payload}\n\n`;
    }
    return new Response(payload, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream', ...(session ? { 'Mcp-Session-Id': session } : {}) },
    });
  };
  api.setResponseHook((url, init) => {
    if (init.method === 'DELETE') return null;
    const msg = JSON.parse(init.body);
    if (msg.method === 'initialize') {
      return sse({
        jsonrpc: '2.0', id: msg.id,
        result: {
          protocolVersion: '2025-06-18', serverInfo: { name: 'cua-driver', version: '0.28.0' },
          capabilities: { tools: {} },
        },
      }, 'mcp-space-1', true);
    }
    if (msg.method === 'tools/list') {
      return sse({ jsonrpc: '2.0', id: msg.id, result: { tools: [
        ...['get_window_state', 'get_desktop_state', 'click', 'type_text', 'verify_state']
          .map((name) => ({ name })),
      ] } });
    }
    return sse({ jsonrpc: '2.0', id: msg.id, result: { ok: true, status: 'applied' } });
  });

  // Comment-only SSE frames with no data field are explicitly rejected.
  const commentOnly = server();
  commentOnly.setResponseHook(() => new Response(': pending\n\n', {
    status: 200, headers: { 'Content-Type': 'text/event-stream' },
  }));
  await assert.rejects(client(commentOnly).connect(), /stream ended without a JSON response/);
  const emptySse = server();
  emptySse.setResponseHook(() => new Response(null, {
    status: 200, headers: { 'Content-Type': 'text/event-stream' },
  }));
  await assert.rejects(client(emptySse).connect(), /response body unavailable/);

  const c = client(api);
  const ready = await c.connect();
  assert.equal(ready.ready, true);
  assert.equal(ready.driver, 'cua-driver');
  assert.equal(api.log[0].headers.Accept, 'application/json, text/event-stream');
  assert.equal(api.log.at(-1).headers.Accept, 'application/json, text/event-stream');
  assert.equal(api.log[0].headers['Mcp-Session-Id'], undefined);
  assert.equal(api.log[2].headers['Mcp-Session-Id'], 'mcp-space-1');
  assert.equal(api.log.at(-1).headers['Mcp-Session-Id'], 'mcp-space-1');
  const result = await c.callTool({ name: 'get_desktop_state', arguments: { display_id: 'primary' } });
  assert.deepEqual(result, { ok: true, status: 'applied' });
  assert.deepEqual(api.log.filter((item) => item.body && item.method === 'POST')
    .map((item) => JSON.parse(item.body).method),
    ['initialize', 'notifications/initialized', 'tools/list', 'tools/call']);
  assert.deepEqual(await c.close(), { closed: true });
  const deletesOnly = api.log.filter((item) => item.method === 'DELETE').length;
  assert.equal(deletesOnly, 1);
});

test('CUA Spaces sends the negotiated protocol version on initialized and subsequent POSTs', async () => {
  const api = server();
  api.setResponseHook((url, init) => {
    if (init.method !== 'POST') return null;
    const message = JSON.parse(init.body);
    if (message.method === 'initialize') return null;
    if (init.headers['MCP-Protocol-Version'] !== '2025-06-18') {
      return respond({ error: 'Missing MCP-Protocol-Version' }, null, 400);
    }
    return null;
  });
  const c = client(api);
  await c.connect();
  await c.callTool({ name: 'get_desktop_state', arguments: {} });
  assert.equal(api.log[0].headers['MCP-Protocol-Version'], undefined);
  assert.ok(api.log.slice(1).every((entry) =>
    entry.headers['MCP-Protocol-Version'] === '2025-06-18'));
  await c.close();
  assert.equal(api.log.at(-1).headers['MCP-Protocol-Version'], '2025-06-18');
});

test('CUA Spaces SSE ignores progress notifications before matching response in one or multiple chunks', async () => {
  for (const chunks of [1, 3]) {
    const api = server();
    api.setResponseHook((url, init) => {
      if (init.method !== 'POST') return null;
      const message = JSON.parse(init.body);
      if (message.method !== 'tools/call') return null;
      const progress = 'event: message\n' +
        'data: ' + JSON.stringify({
          jsonrpc: '2.0', method: 'notifications/progress',
          params: { progressToken: 'test', progress: 1, total: 2 },
        }) + '\n\n';
      const reply = 'event: message\n' +
        'data: ' + JSON.stringify({
          jsonrpc: '2.0', id: message.id,
          result: { isError: false, structuredContent: { ok: true } },
        }) + '\n\n';
      const text = progress + reply;
      const boundaries = chunks === 1 ? [text] :
        [text.slice(0, 13), text.slice(13, progress.length + 8), text.slice(progress.length + 8)];
      return new Response(new ReadableStream({
        start(controller) {
          for (const part of boundaries) controller.enqueue(new TextEncoder().encode(part));
          controller.close();
        },
      }), { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    });
    const c = client(api);
    await c.connect();
    const result = await c.callTool({ name: 'get_desktop_state', arguments: {} });
    assert.equal(result.structuredContent.ok, true, 'chunk count: ' + chunks);
    await c.close();
  }
});

test('CUA Spaces fails closed on unsolicited SSE server requests before a tool response', async () => {
  const api = server();
  api.setResponseHook((url, init) => {
    if (init.method !== 'POST') return null;
    const message = JSON.parse(init.body);
    if (message.method !== 'tools/call') return null;
    const request = { jsonrpc: '2.0', id: 900, method: 'roots/list', params: {} };
    const reply = { jsonrpc: '2.0', id: message.id, result: { ok: true } };
    return new Response('data: ' + JSON.stringify(request) + '\n\n' +
      'data: ' + JSON.stringify(reply) + '\n\n', {
      status: 200, headers: { 'Content-Type': 'text/event-stream' },
    });
  });
  const c = client(api);
  await c.connect();
  await assert.rejects(c.callTool({ name: 'click', arguments: {} }), /unsolicited server request/);
  await assert.rejects(c.callTool({ name: 'click', arguments: {} }), /initialized explicitly/);
  await c.close();
});

test('CUA Spaces transport is usable only through separate attested CUA window rights', async () => {
  const api = server();
  const mcp = client(api);
  await mcp.connect();
  const grants = [];
  const wrapper = new CuaComputerExtension({
    targetId: 'ephemeral:space:sbx_test1',
    mcpClient: mcp,
    authorize: async (grant) => { grants.push(grant); return grant.capability === 'desktop.observe'; },
    verifySession: async (grant) => ({
      authorized: true, target_id: grant.target_id,
      session_id: 'consent-1', pid: grant.pid, window_id: grant.window_id,
      capabilities: ['desktop.observe', 'desktop.input'],
      expires_at: new Date(Date.now() + 60_000).toISOString(),
    }),
  });
  const args = { target_id: 'ephemeral:space:sbx_test1', pid: 101, window_id: 12 };
  await wrapper.observeWindow(args);
  await assert.rejects(wrapper.click({ ...args, element_token: 's00002a:11' }));
  assert.equal(api.log.filter((item) =>
    item.body && JSON.parse(item.body).params?.name === 'click').length, 0);
  assert.ok(grants.some((grant) => grant.capability === 'desktop.input'));
  await mcp.close();
});

test('CUA Spaces production constructor needs a private service file and explicit opt-in', () => {
  const lstat = () => ({ isFile: () => true, isSymbolicLink: () => false, mode: 0o100600, size: TOKEN.length });
  const readFile = () => TOKEN;
  const env = {
    COMMANDER_CUA_SPACES_MCP: '1', COMMANDER_CUA_SPACES_MCP_URL: URL,
    COMMANDER_CUA_SPACES_APPROVED_HOSTS: 'cua-internal.example',
    COMMANDER_CUA_SPACES_BEARER_FILE: '/etc/commander/cua-spaces.token',
  };
  assert.throws(() => createCuaSpacesMcpClient({
    env: { ...env, COMMANDER_CUA_SPACES_MCP: '0' }, lstat, readFile,
  }), CuaSpacesMcpError);
  assert.throws(() => createCuaSpacesMcpClient({
    env, lstat: () => ({ ...lstat(), mode: 0o100644 }), readFile,
  }), CuaSpacesMcpError);
  const api = server();
  const result = createCuaSpacesMcpClient({ env, lstat, readFile, fetchImpl: api.fetch.bind(api) });
  assert.ok(result instanceof CuaSpacesMcpClient);
  assert.equal(result.token, undefined, 'service bearer must remain private');
});

test('CUA Spaces connect fails closed when the initialized notification is rejected', async () => {
  const api = server();
  api.setResponseHook((url, init) => JSON.parse(init.body).method === 'notifications/initialized'
    ? respond({ error: 'denied' }, null, 400) : null);
  await assert.rejects(client(api).connect(), CuaSpacesMcpError);
  assert.ok(!api.log.some((item) => JSON.parse(item.body).method === 'tools/list'));
});

test('CUA Spaces default bearer reader refuses symlinks and shared files on disk', (t) => {
  if (process.platform === 'win32') return t.skip('POSIX permissions only');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cua-spaces-bearer-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const real = path.join(dir, 'token');
  fs.writeFileSync(real, TOKEN + '\n', { mode: 0o600 });
  const env = {
    COMMANDER_CUA_SPACES_MCP: '1', COMMANDER_CUA_SPACES_MCP_URL: URL,
    COMMANDER_CUA_SPACES_APPROVED_HOSTS: 'cua-internal.example',
    COMMANDER_CUA_SPACES_BEARER_FILE: real,
  };
  const api = server();
  assert.ok(createCuaSpacesMcpClient({ env, fetchImpl: api.fetch.bind(api) }) instanceof CuaSpacesMcpClient);
  const link = path.join(dir, 'link');
  fs.symlinkSync(real, link);
  assert.throws(() => createCuaSpacesMcpClient({
    env: { ...env, COMMANDER_CUA_SPACES_BEARER_FILE: link }, fetchImpl: api.fetch.bind(api),
  }), CuaSpacesMcpError);
  // A symlink swapped in after the lstat check is still refused at open time.
  assert.throws(() => createCuaSpacesMcpClient({
    env: { ...env, COMMANDER_CUA_SPACES_BEARER_FILE: link }, fetchImpl: api.fetch.bind(api),
    lstat: (file) => fs.statSync(file),
  }), CuaSpacesMcpError);
  fs.chmodSync(real, 0o644);
  assert.throws(() => createCuaSpacesMcpClient({ env, fetchImpl: api.fetch.bind(api) }), CuaSpacesMcpError);
  assert.throws(() => createCuaSpacesMcpClient({
    env: { ...env, COMMANDER_CUA_SPACES_BEARER_FILE: path.join(dir, 'missing') },
  }), CuaSpacesMcpError);
  assert.equal(api.log.length, 0);
});


test('CUA Spaces rejects malformed SSE event even when a later event is valid', async () => {
  const api = server();
  api.setResponseHook((url, init) => {
    const msg = JSON.parse(init.body);
    if (msg.method !== 'initialize') return null;
    const valid = { jsonrpc: '2.0', id: msg.id, result: {
      protocolVersion: '2025-06-18', serverInfo: { name: 'cua-driver' },
      capabilities: { tools: {} },
    } };
    return new Response(`data: not-a-json-object\n\ndata: ${JSON.stringify(valid)}\n\n`, {
      status: 200, headers: { 'Content-Type': 'text/event-stream', 'Mcp-Session-Id': 'mcp-space-1' },
    });
  });
  await assert.rejects(client(api).connect(), /not valid JSON/);
  assert.equal(api.log.length, 1, 'invalid initial response cannot be replaced by later response');
});

test('CUA Spaces rejects coalesced duplicate JSON-RPC SSE response frames', async () => {
  const api = server();
  api.setResponseHook((url, init) => {
    const msg = JSON.parse(init.body);
    if (msg.method !== 'initialize') return null;
    const event = `data: ${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {
      protocolVersion: '2025-06-18', serverInfo: { name: 'cua-driver' }, capabilities: { tools: {} },
    } })}\n\n`;
    return new Response(event + event, {
      status: 200, headers: { 'Content-Type': 'text/event-stream', 'Mcp-Session-Id': 'mcp-space-1' },
    });
  });
  await assert.rejects(client(api).connect(), /multiple SSE response events/);
});

test('CUA Spaces accepts SSE comments between data lines and metadata on final frame', async () => {
  const api = server();
  api.setResponseHook((url, init) => {
    if (init.method !== 'POST') return null;
    const msg = JSON.parse(init.body);
    if (msg.method !== 'initialize') return null;
    const payload = JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {
      protocolVersion: '2025-06-18', serverInfo: { name: 'cua-driver' }, capabilities: { tools: {} },
    } });
    const cut = payload.indexOf(',"serverInfo"');
    const event = `event: message\ndata: ${payload.slice(0, cut)}\n: heartbeat\ndata: ${payload.slice(cut)}`;
    return new Response(event, {
      status: 200, headers: { 'Content-Type': 'text/event-stream', 'Mcp-Session-Id': 'mcp-space-1' },
    });
  });
  const c = client(api);
  assert.equal((await c.connect()).ready, true);
  await c.close();
});

test('CUA Spaces closes cleanly when the server does not support explicit DELETE (405)', async () => {
  const api = server();
  const c = client(api);
  await c.connect();
  api.setResponseHook((url, init) =>
    init.method === 'DELETE' ? new Response(null, { status: 405 }) : null);
  assert.deepEqual(await c.close(), { closed: true });
  assert.deepEqual(await c.close(), { closed: true, alreadyClosed: true });
  assert.equal(api.log.filter((item) => item.method === 'DELETE').length, 1);
});

test('CUA Spaces marks a malformed tools/call reply ambiguous and never replays the effect', async () => {
  const api = server();
  const c = client(api);
  await c.connect();
  api.setResponseHook((url, init) => {
    if (init.method !== 'POST') return null;
    const body = JSON.parse(init.body);
    return body.method === 'tools/call'
      ? new Response('this is not a json-rpc reply', {
          status: 200, headers: { 'Content-Type': 'application/json' },
        })
      : null;
  });
  const error = await c.callTool({ name: 'click', arguments: { pid: 12, window_id: 13 } }).then(
    () => { throw new Error('must reject'); },
    (rejected) => rejected
  );
  assert.ok(error instanceof CuaSpacesMcpError);
  assert.equal(error.ambiguous, true, 'a dispatched effect with an unverifiable reply is ambiguous');
  assert.equal(error.recoveryRequired, true);
  const before = api.log.length;
  await assert.rejects(
    c.callTool({ name: 'click', arguments: { pid: 12, window_id: 13 } }),
    CuaSpacesMcpError
  );
  assert.equal(api.log.length, before, 'ambiguous outcomes are never auto-replayed');
  assert.deepEqual(await c.close(), { closed: true });
});

test('CUA Spaces marks a mid-stream transport failure on tools/call ambiguous too', async () => {
  const api = server();
  const c = client(api);
  await c.connect();
  api.setResponseHook((url, init) => {
    if (init.method !== 'POST') return null;
    const body = JSON.parse(init.body);
    return body.method === 'tools/call'
      ? new Response(new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('{"jsonrpc":"2.0"'));
            controller.error(new TypeError('connection reset mid-stream'));
          },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      : null;
  });
  const error = await c.callTool({ name: 'click', arguments: { pid: 12, window_id: 13 } }).then(
    () => { throw new Error('must reject'); },
    (rejected) => rejected
  );
  assert.ok(error instanceof CuaSpacesMcpError);
  assert.equal(error.ambiguous, true, 'a mid-stream failure after dispatch is unverifiable');
  assert.equal(error.recoveryRequired, true);
  assert.deepEqual(await c.close(), { closed: true });
});

test('CUA Spaces treats error-plus-result and malformed errors on tools/call as ambiguous', async () => {
  // A reply carrying both a well-formed error and a result is malformed: it
  // cannot prove the server rejected the dispatched effect.
  const apiBoth = server();
  const cBoth = client(apiBoth);
  await cBoth.connect();
  apiBoth.setResponseHook((url, init) => {
    if (init.method !== 'POST') return null;
    const body = JSON.parse(init.body);
    return body.method === 'tools/call'
      ? respond({ jsonrpc: '2.0', id: body.id, error: { code: -32603, message: 'denied' }, result: { ok: true } })
      : null;
  });
  const bothError = await cBoth.callTool({ name: 'click', arguments: { pid: 1, window_id: 2 } }).then(
    () => { throw new Error('must reject'); },
    (rejected) => rejected
  );
  assert.equal(bothError.ambiguous, true, 'error+result cannot prove rejection');
  assert.deepEqual(await cBoth.close(), { closed: true });

  // A non-object error payload is malformed for the same reason.
  const apiStr = server();
  const cStr = client(apiStr);
  await cStr.connect();
  apiStr.setResponseHook((url, init) => {
    if (init.method !== 'POST') return null;
    const body = JSON.parse(init.body);
    return body.method === 'tools/call'
      ? respond({ jsonrpc: '2.0', id: body.id, error: 'failed' })
      : null;
  });
  const strError = await cStr.callTool({ name: 'click', arguments: { pid: 1, window_id: 2 } }).then(
    () => { throw new Error('must reject'); },
    (rejected) => rejected
  );
  assert.equal(strError.ambiguous, true, 'a non-object error does not prove rejection');
  assert.deepEqual(await cStr.close(), { closed: true });
});

test('CUA Spaces keeps a JSON-RPC error a definite rejection, not an ambiguous outcome', async () => {
  const api = server();
  const c = client(api);
  await c.connect();
  api.setResponseHook((url, init) => {
    if (init.method !== 'POST') return null;
    const body = JSON.parse(init.body);
    return body.method === 'tools/call'
      ? respond({ jsonrpc: '2.0', id: body.id, error: { code: -32603, message: 'denied' } })
      : null;
  });
  const error = await c.callTool({ name: 'click', arguments: { pid: 12, window_id: 13 } }).then(
    () => { throw new Error('must reject'); },
    (rejected) => rejected
  );
  assert.ok(error instanceof CuaSpacesMcpError);
  assert.equal(error.ambiguous, false, 'a definite server rejection is not ambiguous');
  assert.deepEqual(await c.close(), { closed: true });
});

test('createCuaSpacesMcpClient forwards bounded response and timeout limits', async () => {
  const api = server();
  const c = createCuaSpacesMcpClient({
    env: {
      COMMANDER_CUA_SPACES_MCP: '1',
      COMMANDER_CUA_SPACES_MCP_URL: URL,
      COMMANDER_CUA_SPACES_BEARER_FILE: '/run/secrets/cua-spaces-bearer',
      COMMANDER_CUA_SPACES_APPROVED_HOSTS: 'cua-internal.example',
    },
    lstat: () => ({ isFile: () => true, isSymbolicLink: () => false, mode: 0o600, size: 44 }),
    readFile: () => `${TOKEN}\n`,
    fetchImpl: api.fetch.bind(api),
    timeoutMs: 5000,
    maxResponseBytes: 2048,
  });
  await c.connect();
  api.setResponseHook((url, init) => {
    if (init.method !== 'POST') return null;
    const body = JSON.parse(init.body);
    return body.method === 'tools/call'
      ? respond({ jsonrpc: '2.0', id: body.id,
          result: { isError: false, structuredContent: { pad: 'x'.repeat(4096) } } })
      : null;
  });
  // The forwarded 2 KiB bound trips where the 64 MiB default would not, and the
  // dispatched effect stays ambiguous because its outcome is unverifiable.
  const error = await c.callTool({ name: 'click', arguments: { pid: 12, window_id: 13 } }).then(
    () => { throw new Error('must reject'); },
    (rejected) => rejected
  );
  assert.match(error.message, /exceeds size budget/);
  assert.equal(error.ambiguous, true);
  assert.deepEqual(await c.close(), { closed: true });
});
