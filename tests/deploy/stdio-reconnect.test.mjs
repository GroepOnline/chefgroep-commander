import { spawn } from 'node:child_process';
import { once } from 'node:events';
import http from 'node:http';
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';

const executable = fileURLToPath(
  new URL('../../packages/mcp-compat/bin/commander-stdio.mjs', import.meta.url)
);

const init = (id) => ({
  jsonrpc: '2.0',
  id,
  method: 'initialize',
  params: {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'reconnect-test', version: '1' },
  },
});

async function listen(handler) {
  const server = http.createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, url: `http://127.0.0.1:${server.address().port}/mcp` };
}
test('stdio reinitialize starts a fresh underlying HTTP session', { timeout: 5000 }, async (t) => {
  const seenSessions = [];
  let nextSession = 0;
  const { server, url } = await listen((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => {
      // Parallel test scheduling can deliver an abandoned HTTP request with an
      // empty body. Reject it without throwing in the fixture event handler;
      // only actual JSON-RPC requests participate in the session assertion.
      let message;
      try {
        if (!body.trim()) throw new SyntaxError('empty RPC body');
        message = JSON.parse(body);
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: 'invalid RPC body' }));
        return;
      }
      seenSessions.push(req.headers['mcp-session-id'] ?? null);
      const headers = { 'content-type': 'application/json' };
      let result = { tools: [] };
      if (message.method === 'initialize') {
        headers['mcp-session-id'] = `session-${++nextSession}`;
        result = {
          protocolVersion: '2025-06-18',
          capabilities: {},
          serverInfo: { name: 'reconnect-fixture', version: '1' },
        };
      }
      res.writeHead(200, headers);
      res.end(JSON.stringify({ jsonrpc: '2.0', id: message.id, result }));
    });
  });
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  const child = spawn(executable, [], {
    env: { PATH: process.env.PATH, COMMANDER_MCP_URL: url },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  child.stdout.setEncoding('utf8');
  const waiting = [];
  let buffered = '';
  child.stdout.on('data', (chunk) => {
    buffered += chunk;
    for (;;) {
      const newline = buffered.indexOf('\n');
      if (newline < 0) break;
      const line = buffered.slice(0, newline);
      buffered = buffered.slice(newline + 1);
      waiting.shift()?.(JSON.parse(line));
    }
  });
  const exited = once(child, 'close');
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await exited;
  });
  const send = (message) => {
    const response = new Promise((resolve) => waiting.push(resolve));
    child.stdin.write(JSON.stringify(message) + '\n');
    return response;
  };
  assert.ok((await send(init('first'))).result.serverInfo);
  assert.ok((await send(init('second'))).result.serverInfo);
  await send({ jsonrpc: '2.0', id: 'list', method: 'tools/list' });

  assert.deepEqual(seenSessions, [null, null, 'session-2']);
  child.stdin.end();
  assert.equal((await exited)[0], 0);
});
