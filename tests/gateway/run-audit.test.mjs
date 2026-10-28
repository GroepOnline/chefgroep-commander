// d60f89aa: this suite exercises supervisor mechanics on the Node fallback and
// explicitly acknowledges its unconstrained sandbox execution (see packages/jobs/src/supervisor.js).
process.env.COMMANDER_ALLOW_UNCONFINED_SANDBOX = '1';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createGateway } from '../../packages/gateway/src/server.mjs';
import { Policy } from '../../packages/policy/src/index.js';
import { decodeRunResult } from '../../packages/protocol/src/index.js';

async function mcp(url, { body, sessionId } = {}) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  if (sessionId) headers['Mcp-Session-Id'] = sessionId;
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  const json = await res.json();
  return { res, json, sessionId: res.headers.get('mcp-session-id') };
}

test('machine.run with persistDir returns a decodeable RunResult audit_id', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-gw-audit-'));
  const persistDir = path.join(cwd, 'state');
  await fs.mkdir(persistDir, { recursive: true });
  const gw = createGateway({
    deviceId: 'dev-audit-gw',
    cwd,
    persistDir,
    allowedDirectories: [cwd],
    taskPolicy: Policy.sandboxed({ allowedDirectories: [cwd], capabilities: ['process.shell'] }),
  });
  const { url } = await gw.listen();
  try {
    const init = await mcp(url, {
      body: {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'test', version: '0' },
        },
      },
    });
    const run = await mcp(url, {
      sessionId: init.sessionId,
      body: {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'machine.run',
          arguments: {
            device_id: 'dev-audit-gw',
            session_id: 'chat-audit',
            command: 'printf hello',
          },
        },
      },
    });
    assert.equal(run.res.status, 200);
    const env = run.json.result.structuredContent;
    const decoded = decodeRunResult(env);
    assert.match(decoded.audit_id, /^aud_[0-9a-f]{32}$/);
    await fs.stat(path.join(persistDir, 'audit.sqlite'));
  } finally {
    await gw.close();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});
