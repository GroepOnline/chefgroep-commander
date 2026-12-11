#!/usr/bin/env node
/**
 * 1-command local DevEx entrypoint for ChefGroep Commander:
 *   node scripts/commander-dev.mjs dev    -> starts loopback gateway with ephemeral dev token
 *   node scripts/commander-dev.mjs health -> check Commander identity and gateway/runtime ok flags
 *   node scripts/commander-dev.mjs smoke  -> boots ephemeral gateway, checks /healthz, initializes MCP, lists tools and jobs, then closes the session
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createGateway } from '../packages/gateway/src/server.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_PORT = Number(process.env.COMMANDER_DEV_PORT || 43110);
const DEFAULT_HOST = '127.0.0.1';

async function checkHealth(baseUrl) {
  const res = await fetch(`${baseUrl}/healthz`, {
    headers: { accept: 'application/json' },
  });
  let body;
  try {
    body = await res.json();
  } catch {
    throw new Error(`/healthz returned non-JSON (HTTP ${res.status})`);
  }
  const ok =
    res.ok &&
    body?.service === 'chefgroep-commander-gateway' &&
    body.ok === true &&
    body.runtime?.ok === true;
  return { status: res.status, ok, body };
}

async function mcpPost(baseUrl, payload, { token, sessionId } = {}) {
  const headers = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'mcp-protocol-version': '2025-06-18',
  };
  if (token) headers.authorization = `Bearer ${token}`;
  if (sessionId) headers['mcp-session-id'] = sessionId;
  const res = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error(`MCP POST HTTP ${res.status} non-JSON: ${text.slice(0, 200)}`);
  }
  return { res, json, sessionId: res.headers.get('mcp-session-id') };
}

async function runSmoke() {
  const persistDir = fs.mkdtempSync(path.join(os.tmpdir(), 'commander-smoke-'));
  const token = crypto.randomBytes(24).toString('hex');
  const gw = createGateway({
    host: DEFAULT_HOST,
    port: 0,
    deviceId: 'local-dev',
    cwd: persistDir,
    persistDir,
    bearerToken: token,
  });
  try {
    const addr = await gw.listen();
    const port = typeof addr === 'object' && addr?.port ? addr.port : gw.server.address().port;
    const baseUrl = `http://${DEFAULT_HOST}:${port}`;

    // 1. Strict /healthz check
    const health = await checkHealth(baseUrl);
    if (!health.ok) {
      throw new Error(`Unexpected /healthz payload: ${JSON.stringify(health.body)}`);
    }

    // 2. MCP initialize -> Mcp-Session-Id
    const init = await mcpPost(
      baseUrl,
      {
        jsonrpc: '2.0',
        id: 1,
        method: 'initialize',
        params: {
          protocolVersion: '2025-06-18',
          capabilities: {},
          clientInfo: { name: 'commander-dev-smoke', version: '1.0.0' },
        },
      },
      { token }
    );
    if (!init.res.ok || !init.sessionId || init.json.error) {
      throw new Error(`MCP initialize failed: ${JSON.stringify(init.json)}`);
    }

    // 3. tools/list
    const list = await mcpPost(
      baseUrl,
      { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} },
      { token, sessionId: init.sessionId }
    );
    const toolNames = (list.json?.result?.tools || []).map((t) => t.name);
    if (!toolNames.includes('machine.run') || !toolNames.includes('machine.lease')) {
      throw new Error(`Missing core tools in tools/list: ${toolNames.join(', ')}`);
    }

    // 4. List jobs through MCP without starting a command or touching the workspace.
    const jobsRes = await mcpPost(
      baseUrl,
      {
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: {
          name: 'machine.job',
          arguments: { device_id: 'local-dev', action: 'list' },
        },
      },
      { token, sessionId: init.sessionId }
    );
    if (!jobsRes.res.ok || jobsRes.json.error || jobsRes.json?.result?.isError) {
      throw new Error(`machine.job list failed: ${JSON.stringify(jobsRes.json).slice(0, 300)}`);
    }

    // 5. Clean MCP session teardown via DELETE /mcp
    const delRes = await fetch(`${baseUrl}/mcp`, {
      method: 'DELETE',
      headers: {
        authorization: `Bearer ${token}`,
        'mcp-session-id': init.sessionId,
        'mcp-protocol-version': '2025-06-18',
      },
    });
    if (!delRes.ok) {
      throw new Error(`DELETE /mcp session teardown failed: HTTP ${delRes.status}`);
    }

    console.log(
      JSON.stringify({
        ok: true,
        base_url: baseUrl,
        health_status: health.body.status,
        tools_count: toolNames.length,
        smoke_marker: 'COMMANDER_SMOKE_OK',
      })
    );
  } finally {
    await gw.close();
    fs.rmSync(persistDir, { recursive: true, force: true });
  }
}

async function runDev() {
  const persistDir = path.join(ROOT, '.commander-dev');
  fs.mkdirSync(persistDir, { recursive: true });
  const configuredToken = process.env.COMMANDER_MCP_TOKEN;
  const token = configuredToken || crypto.randomBytes(24).toString('hex');
  const gw = createGateway({
    host: DEFAULT_HOST,
    port: DEFAULT_PORT,
    deviceId: process.env.COMMANDER_DEVICE_ID || 'local-dev',
    cwd: ROOT,
    persistDir,
    bearerToken: token,
  });
  await gw.listen();
  const port = gw.server.address().port;
  console.log(`Commander gateway ready: http://${DEFAULT_HOST}:${port}/mcp`);
  console.log(`Health endpoint:         http://${DEFAULT_HOST}:${port}/healthz`);
  console.log(
    configuredToken
      ? 'Using COMMANDER_MCP_TOKEN from the environment.'
      : 'Using a private temporary token. To connect an MCP client, set COMMANDER_MCP_TOKEN in both environments and restart dev.'
  );
  const shutdown = async () => {
    await gw.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

const cmd = process.argv[2] || 'smoke';
if (cmd === 'smoke') {
  await runSmoke();
} else if (cmd === 'dev') {
  await runDev();
} else if (cmd === 'health') {
  const baseUrl = process.argv[3] || `http://${DEFAULT_HOST}:${DEFAULT_PORT}`;
  const result = await checkHealth(baseUrl);
  console.log(JSON.stringify(result));
  if (!result.ok) process.exit(1);
} else {
  console.error('Usage: node scripts/commander-dev.mjs <dev|health|smoke>');
  process.exit(2);
}
