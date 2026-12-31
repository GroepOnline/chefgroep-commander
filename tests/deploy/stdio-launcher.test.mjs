import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createGateway } from '../../packages/gateway/src/server.mjs';
import { HttpMcpClient, MAX_TIMEOUT_MS } from '../../packages/mcp-compat/src/loopback-client.mjs';
import { toolTimeoutMs } from '../../packages/mcp-compat/bin/commander-stdio.mjs';

const executable = fileURLToPath(
  new URL('../../packages/mcp-compat/bin/commander-stdio.mjs', import.meta.url)
);

async function gateway(t, bearerToken) {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-stdio-test-'));
  const instance = createGateway({
    deviceId: 'stdio-test',
    cwd,
    allowedDirectories: [cwd],
    bearerToken,
  });
  const { url } = await instance.listen();
  t.after(async () => {
    instance.server.closeAllConnections();
    await instance.close();
    await fs.rm(cwd, { recursive: true, force: true });
  });
  return url;
}

async function server(t, handler) {
  const instance = http.createServer(handler);
  instance.listen(0, '127.0.0.1');
  await once(instance, 'listening');
  t.after(async () => {
    instance.closeAllConnections();
    await new Promise((resolve) => instance.close(resolve));
  });
  return `http://127.0.0.1:${instance.address().port}/mcp`;
}

async function rpcServer(t, handler) {
  return server(t, (req, res) => {
    // Fixtures may receive unrelated loopback probes. Reject those at the HTTP
    // boundary; keep handler assertions outside the JSON parse catch.
    if (req.url !== '/mcp' || req.method !== 'POST') {
      req.resume();
      res.writeHead(req.url !== '/mcp' ? 404 : 405, { allow: 'POST' });
      res.end();
      return;
    }
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => {
      let message;
      try {
        message = JSON.parse(raw);
      } catch {
        res.writeHead(400);
        res.end();
        return;
      }
      if (!message || typeof message !== 'object' || Array.isArray(message)) {
        res.writeHead(400);
        res.end();
        return;
      }
      handler(message, req, res);
    });
  });
}

for (const { name, method, pathname = '/mcp', body, status } of [
  { name: 'GET', method: 'GET', status: 405 },
  { name: 'empty POST', method: 'POST', body: '', status: 400 },
  { name: 'malformed POST', method: 'POST', body: '{', status: 400 },
  { name: 'null POST', method: 'POST', body: 'null', status: 400 },
  { name: 'array POST', method: 'POST', body: '[]', status: 400 },
  { name: 'wrong path', method: 'POST', pathname: '/other', body: '{}', status: 404 },
]) {
  test(
    `RPC fixture rejects ${name} without dispatch and remains usable`,
    { timeout: 5000 },
    async (t) => {
      let dispatched = 0;
      const url = await rpcServer(t, (message, _req, res) => {
        dispatched++;
        res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { pong: true } }));
      });
      const response = await fetch(new URL(pathname, url), {
        method,
        body,
        signal: AbortSignal.timeout(1000),
      });
      assert.equal(response.status, status);
      await response.text();
      assert.equal(dispatched, 0);
      const client = new HttpMcpClient(url, { token: '' });
      t.after(() => client.close());
      assert.deepEqual(await client.call('ping'), { pong: true });
      assert.equal(dispatched, 1);
    }
  );
}

function launcher(t, url, token, args = []) {
  const env = { PATH: process.env.PATH };
  if (url !== undefined) env.COMMANDER_MCP_URL = url;
  if (token !== undefined) env.COMMANDER_MCP_TOKEN = token;
  // Execute the actual chmod+x artifact, not node source.ts, a shell, or a fake.
  const child = spawn(executable, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
  let output = '';
  let stderr = '';
  const messages = [];
  const waiting = [];
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => {
    stderr += chunk;
  });
  child.stdin.on('error', () => {});
  child.stdout.on('data', (chunk) => {
    output += chunk;
    let newline;
    while ((newline = output.indexOf('\n')) >= 0) {
      const line = output.slice(0, newline);
      output = output.slice(newline + 1);
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        parsed = line;
      }
      messages.push(parsed);
      waiting.shift()?.(parsed);
    }
  });
  const exited = once(child, 'close');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await exited;
  });
  return {
    child,
    messages,
    exited,
    stderr: () => stderr,
    send(value) {
      const result = new Promise((resolve) => waiting.push(resolve));
      child.stdin.write(JSON.stringify(value) + '\n');
      return result;
    },
  };
}

const init = (id = 1) => ({
  jsonrpc: '2.0',
  id,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'stdio-test', version: '1' },
  },
});

test(
  'exact executable preserves real gateway initialization, machine catalog, IDs and RPC errors',
  { timeout: 8000 },
  async (t) => {
    const url = await gateway(t);
    const direct = new HttpMcpClient(url, { token: '' });
    t.after(() => direct.close());
    const expected = await direct.initialize();
    const client = launcher(t, url);
    const initialized = await client.send(init('client:init'));
    assert.equal(initialized.id, 'client:init');
    assert.deepEqual(initialized.result, expected);
    assert.equal(initialized.result.serverInfo.name, 'chefgroep-commander-gateway');
    const listed = await client.send({ jsonrpc: '2.0', id: 0, method: 'tools/list' });
    assert.equal(listed.id, 0);
    assert.deepEqual(listed.result, await direct.call('tools/list'));
    assert.ok(listed.result.tools.some((tool) => tool.name === 'machine.task'));
    assert.ok(listed.result.tools.every((tool) => tool.name.startsWith('machine.')));
    const unknown = await client.send({ jsonrpc: '2.0', id: 'unknown-method', method: 'not-a-method' });
    assert.equal(unknown.id, 'unknown-method');
    assert.equal(unknown.error.code, -32601);
    const nullId = await client.send({ jsonrpc: '2.0', id: null, method: 'not-a-method' });
    assert.equal(nullId.id, null);
    assert.equal(nullId.error.code, -32600);
    client.child.stdin.write(
      JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n'
    );
    const ping = await client.send({ jsonrpc: '2.0', id: 'after-notification', method: 'ping' });
    assert.equal(ping.id, 'after-notification');
    assert.equal(client.messages.length, 5);
    client.child.stdin.end();
    assert.equal((await client.exited)[0], 0);
    assert.equal(client.stderr(), '');
  }
);

test(
  'gateway token is used only for auth; missing token produces typed safe HTTP error',
  { timeout: 8000 },
  async (t) => {
    const token = 'fixture-token-must-not-appear';
    const url = await gateway(t, token);
    const allowed = launcher(t, url, token);
    assert.ok((await allowed.send(init())).result.serverInfo);
    const denied = launcher(t, url);
    const response = await denied.send(init('denied'));
    assert.equal(response.error.data.code, 'http_401');
    assert.doesNotMatch(
      JSON.stringify(response) + denied.stderr() + allowed.stderr(),
      new RegExp(token)
    );
  }
);

test(
  'opaque token reflected in upstream RPC code/message/nested data never reaches HTTP evidence or stdio',
  { timeout: 5000 },
  async (t) => {
    const token = 'OpaqueConfiguredTokenAlnum123';
    const url = await rpcServer(t, (message, req, res) => {
      assert.equal(req.headers.authorization, `Bearer ${token}`);
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: message.id,
          extra: token,
          error: {
            code: -32003,
            message: `upstream reflected ${token}`,
            data: { code: token, nested: { secret: token } },
            extra: token,
          },
        })
      );
    });
    const httpClient = new HttpMcpClient(url, { token });
    await assert.rejects(httpClient.initialize(), (error) => {
      assert.equal(error.message, 'http_rpc_error');
      assert.equal(error.code, 'http_rpc_error');
      assert.equal(error.rpcError.code, -32003);
      assert.ok(!JSON.stringify(error).includes(token));
      return true;
    });
    const stdio = launcher(t, url, token);
    const response = await stdio.send(init('original-id'));
    assert.deepEqual(response, {
      jsonrpc: '2.0',
      id: 'original-id',
      error: {
        code: -32003,
        message: 'http_rpc_error',
        data: { code: 'http_rpc_error' },
      },
    });
    stdio.child.stdin.end();
    assert.equal((await stdio.exited)[0], 0);
    assert.ok(!(JSON.stringify(stdio.messages) + stdio.stderr()).includes(token));
  }
);

test(
  'only known policy-denial evidence survives, with an exact-token collision guard',
  { timeout: 5000 },
  async (t) => {
    const url = await rpcServer(t, (message, _req, res) => {
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: message.id,
          error: {
            code: -32003,
            message: 'raw untrusted details',
            data: { code: 'POLICY_DENIED' },
          },
        })
      );
    });
    const normal = new HttpMcpClient(url, { token: 'opaque-other-token' });
    await assert.rejects(normal.initialize(), (error) => {
      assert.equal(error.code, 'POLICY_DENIED');
      assert.deepEqual(error.rpcError, {
        code: -32003,
        message: 'POLICY_DENIED',
        data: { code: 'POLICY_DENIED' },
      });
      return true;
    });
    const collision = new HttpMcpClient(url, { token: 'POLICY_DENIED' });
    await assert.rejects(collision.initialize(), (error) => {
      assert.equal(error.code, 'http_rpc_error');
      assert.ok(!JSON.stringify(error).includes('POLICY_DENIED'));
      return true;
    });
    const stdio = launcher(t, url, 'POLICY_DENIED');
    const response = await stdio.send(init());
    assert.equal(response.error.code, -32003);
    assert.equal(response.error.data.code, 'http_rpc_error');
    assert.ok(!JSON.stringify(response).includes('POLICY_DENIED'));
  }
);

test(
  'missing, credentialed, queried, fragmented and remote endpoints fail before transport',
  { timeout: 8000 },
  async (t) => {
    for (const url of [
      undefined,
      'https://127.0.0.1/mcp',
      'http://example.invalid/mcp',
      'http://username:secret@127.0.0.1/mcp',
      'http://127.0.0.1/mcp?token=secret',
      'http://127.0.0.1/mcp#secret',
    ]) {
      const client = launcher(t, url);
      assert.equal((await client.exited)[0], 1);
      assert.equal(client.messages.length, 0);
      assert.match(client.stderr(), /commander_url_/);
      assert.doesNotMatch(client.stderr(), /secret|username/);
    }
  }
);

test('redirect never follows its destination or forwards auth', { timeout: 5000 }, async (t) => {
  let contacted = 0;
  const destination = await server(t, (_req, res) => {
    contacted++;
    res.end('{}');
  });
  const origin = await server(t, (_req, res) => {
    res.writeHead(307, { location: destination });
    res.end();
  });
  const client = launcher(t, origin, 'fixture-redirect-token');
  const response = await client.send(init());
  assert.equal(response.error.data.code, 'http_transport_failed');
  assert.equal(contacted, 0);
  assert.doesNotMatch(client.stderr() + JSON.stringify(response), /fixture-redirect-token/);
});

test(
  'HTTP per-call deadline spans headers plus stalled response body; failed init cannot commit session',
  { timeout: 5000 },
  async (t) => {
    const url = await server(t, (_req, res) => {
      res.writeHead(200, {
        'content-type': 'application/json',
        'mcp-session-id': 'must-not-commit',
      });
      res.flushHeaders();
      res.write('{');
    });
    const client = new HttpMcpClient(url, { timeoutMs: 1000, token: '' });
    const before = Date.now();
    await assert.rejects(client.call('initialize', {}, { timeoutMs: 40 }), /http_probe_timeout/);
    assert.ok(Date.now() - before < 1000);
    assert.equal(client.sessionId, null);
    assert.equal(client.controllers.size, 0);
    client.close();
    await assert.rejects(client.call('ping'), /http_client_closed/);
  }
);

test(
  'actual launcher task deadline covers stalled body and returns typed failure',
  { timeout: 8000 },
  async (t) => {
    const url = await server(t, (_req, res) => {
      res.writeHead(200);
      res.flushHeaders();
      res.write('{');
    });
    const client = launcher(t, url);
    const response = await client.send({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'machine.task', arguments: { timeout_ms: 1 } },
    });
    assert.equal(response.id, 3);
    assert.equal(response.error.data.code, 'http_probe_timeout');
    client.child.stdin.end();
    assert.equal((await client.exited)[0], 0);
  }
);

test(
  'machine.task can finish beyond the generic ten-second HTTP timeout',
  { timeout: 14000 },
  async (t) => {
    const timers = new Set();
    t.after(() => {
      for (const timer of timers) clearTimeout(timer);
    });
    const url = await rpcServer(t, (message, _req, res) => {
      timers.add(
        setTimeout(
          () =>
            res.end(
              JSON.stringify({
                jsonrpc: '2.0',
                id: message.id,
                result: { structuredContent: { status: 'done' } },
              })
            ),
          10_100
        )
      );
    });
    const client = launcher(t, url);
    const before = performance.now();
    const response = await client.send({
      jsonrpc: '2.0',
      id: 'long-task',
      method: 'tools/call',
      params: { name: 'machine.task', arguments: { timeout_ms: 12_000 } },
    });
    assert.ok(performance.now() - before >= 10_000);
    assert.equal(response.id, 'long-task');
    assert.equal(response.result.structuredContent.status, 'done');
    client.child.stdin.end();
    assert.equal((await client.exited)[0], 0);
  }
);

test(
  'HTTP errors and invalid response IDs are safe and do not commit session',
  { timeout: 5000 },
  async (t) => {
    const url = await server(t, (_req, res) => {
      res.writeHead(200, { 'mcp-session-id': 'untrusted-session' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: 999, result: { secret: 'never print' } }));
    });
    const client = new HttpMcpClient(url, { token: '' });
    await assert.rejects(client.initialize(), /http_invalid_rpc_response/);
    assert.equal(client.sessionId, null);
    assert.throws(
      () => new HttpMcpClient(url, { timeoutMs: MAX_TIMEOUT_MS + 1 }),
      /http_invalid_timeout/
    );
    assert.throws(() => new HttpMcpClient(url, { timeoutMs: NaN }), /http_invalid_timeout/);
    assert.throws(() => new HttpMcpClient(url, { token: 'line\nbreak' }), /http_invalid_token/);
  }
);

test(
  'client reconnect replaces its successful session and close aborts active reads',
  { timeout: 5000 },
  async (t) => {
    const url = await gateway(t);
    const client = new HttpMcpClient(url, { token: '' });
    await client.initialize();
    const initialSession = client.sessionId;
    await client.reconnect();
    assert.notEqual(client.sessionId, initialSession);
    const stalled = await server(t, (_req, res) => {
      res.writeHead(200);
      res.flushHeaders();
      res.write('{');
    });
    const active = new HttpMcpClient(stalled, { token: '' });
    const pending = active.initialize();
    active.close();
    await assert.rejects(pending, /http_client_closed/);
    assert.equal(active.controllers.size, 0);
  }
);

test(
  'malformed input recovers but oversized/truncated input and EOF during request terminate boundedly',
  { timeout: 8000 },
  async (t) => {
    const url = await gateway(t);
    const client = launcher(t, url);
    client.child.stdin.write('not-json\n');
    // Queue parser error and initialize together; wait on process completion to inspect both.
    client.child.stdin.write(JSON.stringify(init()) + '\n');
    client.child.stdin.end();
    assert.equal((await client.exited)[0], 0);
    assert.equal(client.messages[0].error.code, -32700);
    assert.ok(client.messages[1].result.serverInfo);
    const oversized = launcher(t, url);
    oversized.child.stdin.write('x'.repeat(1024 * 1024 + 1));
    assert.equal((await oversized.exited)[0], 1);
    assert.match(oversized.stderr(), /stdio_input_too_large/);
    const truncated = launcher(t, url);
    truncated.child.stdin.end('{');
    assert.equal((await truncated.exited)[0], 1);
    assert.match(truncated.stderr(), /stdio_truncated_input/);
    const stalled = await server(t, (_req, res) => {
      res.writeHead(200);
      res.flushHeaders();
      res.write('{');
    });
    const closing = launcher(t, stalled);
    closing.child.stdin.end(JSON.stringify(init()) + '\n');
    assert.equal((await closing.exited)[0], 1);
    assert.match(closing.stderr(), /stdio_shutdown_timeout/);
  }
);

test('first-party stdio facade declares no donor runtime dependencies', async () => {
  const pkg = JSON.parse(
    await fs.readFile(new URL('../../packages/mcp-compat/package.json', import.meta.url), 'utf8')
  );
  assert.deepEqual(pkg.dependencies, {});
});

test(
  'executable version reads package metadata without requiring a gateway',
  { timeout: 5000 },
  async (t) => {
    const client = launcher(t, undefined, undefined, ['--version']);
    assert.equal((await client.exited)[0], 0);
    const pkg = JSON.parse(
      await fs.readFile(new URL('../../packages/mcp-compat/package.json', import.meta.url), 'utf8')
    );
    assert.deepEqual(client.messages, [`commander-stdio ${pkg.version}`]);
    assert.equal(pkg.bin['commander-stdio'], 'bin/commander-stdio.mjs');
  }
);

test(
  'HttpMcpClient sends MCP-Protocol-Version and Accept, parses SSE, resets sessionId on 404, and sends DELETE on close',
  { timeout: 5000 },
  async (t) => {
    const requests = [];
    let failWith404 = false;
    const url = await server(t, (req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        requests.push({ method: req.method, headers: req.headers, body });
        if (req.method === 'DELETE') {
          res.writeHead(204);
          res.end();
          return;
        }
        if (failWith404) {
          res.writeHead(404);
          res.end();
          return;
        }
        const message = JSON.parse(body);
        if (message.method === 'initialize') {
          res.writeHead(200, {
            'content-type': 'text/event-stream',
            'mcp-session-id': 'sess-sse-1',
          });
          res.end(
            `event: message\ndata: ${JSON.stringify({
              jsonrpc: '2.0',
              id: message.id,
              result: { protocolVersion: '2025-11-25', capabilities: {} },
            })}\n\n`
          );
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { ok: true } }));
      });
    });

    const client = new HttpMcpClient(url, { token: '' });
    const initResult = await client.initialize();
    assert.equal(initResult.protocolVersion, '2025-11-25');
    assert.equal(client.sessionId, 'sess-sse-1');
    assert.equal(requests[0].headers['mcp-protocol-version'], '2025-06-18');
    assert.equal(requests[0].headers.accept, 'application/json, text/event-stream');

    await client.call('ping');
    assert.equal(requests[1].headers['mcp-protocol-version'], '2025-11-25');
    assert.equal(requests[1].headers['mcp-session-id'], 'sess-sse-1');

    failWith404 = true;
    await assert.rejects(client.call('ping'), /http_404/);
    assert.equal(client.sessionId, null);

    failWith404 = false;
    await client.initialize();
    assert.equal(client.sessionId, 'sess-sse-1');
    await client.close();
    const deleteReq = requests.find((entry) => entry.method === 'DELETE');
    assert.ok(deleteReq, 'close() must send DELETE for active session');
    assert.equal(deleteReq.headers['mcp-session-id'], 'sess-sse-1');
    assert.equal(deleteReq.headers['mcp-protocol-version'], '2025-11-25');
  }
);

test(
  'HttpMcpClient handles large SSE JSON batch arrays and chunk-split SSE frames without RangeError',
  { timeout: 5000 },
  async (t) => {
    let releaseSecondChunk;
    const firstChunkRead = new Promise((resolve) => {
      releaseSecondChunk = resolve;
    });
    t.after(() => releaseSecondChunk?.());

    const url = await server(t, (req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        const message = JSON.parse(body);
        req.socket?.setNoDelay?.(true);
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.flushHeaders();
        // 200_000 items exceed V8 Function.prototype.apply/spread argument limits
        // while remaining well under MAX_RESPONSE_BYTES (16 MiB).
        const filler = Array.from({ length: 200_000 }, () => 0);
        const batch = [...filler, { jsonrpc: '2.0', id: message.id, result: { largeBatch: true } }];
        const frame = `event: message\ndata: ${JSON.stringify(batch)}\n\n`;
        const splitAt = Math.floor(frame.length / 2);
        res.write(frame.slice(0, splitAt));
        firstChunkRead.then(() => {
          if (!res.destroyed) res.end(frame.slice(splitAt));
        });
      });
    });

    let chunkCount = 0;
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async (...args) => {
      const response = await originalFetch(...args);
      const body = response.body;
      if (body) {
        const originalGetReader = body.getReader.bind(body);
        body.getReader = (...readerArgs) => {
          const reader = originalGetReader(...readerArgs);
          const originalRead = reader.read.bind(reader);
          reader.read = async () => {
            const chunk = await originalRead();
            if (!chunk.done && chunk.value?.byteLength > 0) {
              chunkCount += 1;
              releaseSecondChunk?.();
            }
            return chunk;
          };
          return reader;
        };
      }
      return response;
    };

    const client = new HttpMcpClient(url, { token: '' });
    try {
      const result = await client.call('ping');
      assert.ok(chunkCount >= 2, `expected >= 2 response chunks, got ${chunkCount}`);
      assert.deepEqual(result, { largeBatch: true });
    } finally {
      globalThis.fetch = originalFetch;
      await client.close();
    }
  }
);

test('commander-stdio permits 40s+ timeout budgets for machine.screenshot and machine.run', () => {
  assert.equal(
    toolTimeoutMs({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'machine.screenshot', arguments: {} },
    }),
    45_000
  );
  assert.equal(
    toolTimeoutMs({
      jsonrpc: '2.0',
      id: 2,
      method: 'tools/call',
      params: { name: 'machine.run', arguments: { command: 'sleep 1' } },
    }),
    45_000
  );
  assert.equal(
    toolTimeoutMs({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'machine.run', arguments: { command: 'sleep 1', timeout_ms: 90_000 } },
    }),
    95_000
  );
  assert.equal(
    toolTimeoutMs({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'machine.devices', arguments: {} },
    }),
    10_000
  );
});
