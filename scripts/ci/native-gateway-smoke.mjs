#!/usr/bin/env node
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createGateway } from '../../packages/gateway/src/server.mjs';
import { Policy } from '../../packages/policy/src/index.js';

async function mcp(url, body, sessionId = null) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  if (sessionId) headers['Mcp-Session-Id'] = sessionId;
  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    throw new Error(`native gateway smoke returned non-JSON response (${response.status})`);
  }
  return { response, json, sessionId: response.headers.get('mcp-session-id') };
}

// Keep transport, JSON-RPC errors and MCP tool errors distinct. A missing
// result must never become an accidental TypeError on structuredContent.
export function requireRpcResult(reply, id) {
  assert.equal(reply.response?.status, 200, `JSON-RPC ${id} HTTP ${reply.response?.status}`);
  assert.equal(reply.json?.jsonrpc, '2.0', `JSON-RPC ${id} protocol mismatch`);
  assert.equal(reply.json?.id, id, `JSON-RPC ${id} response ID mismatch`);
  if (reply.json.error) {
    const { code, message } = reply.json.error;
    throw new Error(`JSON-RPC ${id} error ${code}: ${message}`);
  }
  assert.ok(
    reply.json.result && typeof reply.json.result === 'object',
    `JSON-RPC ${id} missing result: ${JSON.stringify(reply.json)}`,
  );
  return reply.json.result;
}

export function requireRpcError(reply, id) {
  assert.equal(reply.response?.status, 200, `JSON-RPC ${id} HTTP ${reply.response?.status}`);
  assert.equal(reply.json?.jsonrpc, '2.0', `JSON-RPC ${id} protocol mismatch`);
  assert.equal(reply.json?.id, id, `JSON-RPC ${id} response ID mismatch`);
  assert.equal(Object.hasOwn(reply.json, 'result'), false, 'RPC error must not have a result');
  assert.equal(typeof reply.json.error?.code, 'number', 'RPC error must include a numeric code');
  assert.equal(typeof reply.json.error?.message, 'string', 'RPC error must include a message');
  return reply.json.error;
}

export function requireToolContent(reply, id) {
  const tool = requireRpcResult(reply, id);
  assert.equal(tool.isError, false, `MCP tool ${id} returned isError: ${JSON.stringify(tool)}`);
  assert.ok(
    tool.structuredContent && typeof tool.structuredContent === 'object',
    `MCP tool ${id} missing structuredContent: ${JSON.stringify(tool)}`,
  );
  return tool.structuredContent;
}

export async function runNativeGatewaySmoke(commanderdPath) {
  const binary = path.resolve(commanderdPath || '');
  if (!commanderdPath) throw new Error('usage: native-gateway-smoke.mjs <commanderd-path>');
  await fs.access(binary, fs.constants.X_OK);

  const scratchRoot = process.env.RUNNER_TEMP || os.tmpdir();
  const cwd = await fs.mkdtemp(path.join(scratchRoot, 'commander-native-gateway-smoke-'));
  const persistDir = path.join(cwd, 'state');
  await fs.mkdir(persistDir, { recursive: true });

  const gateway = createGateway({
    deviceId: 'ci-native-gateway',
    cwd,
    host: '127.0.0.1',
    port: 0,
    persistDir,
    nativeCommanderdPath: binary,
    allowedDirectories: [cwd],
    // The smoke verifies ambient execution; sandboxed exec stays fail-closed
    // until commanderd installs OS isolation.
    taskPolicy: Policy.trusted({ allowedDirectories: [cwd] }),
  });

  try {
    const { url, healthUrl } = await gateway.listen();
    const init = await mcp(url, {
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'commander-ci', version: '1' },
      },
    });
    const initialized = requireRpcResult(init, 1);
    assert.ok(init.sessionId);
    assert.equal(initialized.serverInfo.name, 'chefgroep-commander-gateway');

    const listed = await mcp(url, {
      jsonrpc: '2.0', id: 2, method: 'tools/list', params: {},
    }, init.sessionId);
    const tools = requireRpcResult(listed, 2).tools;
    assert.deepEqual(
      tools.map((tool) => tool.name),
      ['machine.devices', 'machine.run', 'machine.job', 'machine.lease', 'machine.workspace', 'machine.service', 'machine.screenshot', 'machine.task'],
    );

    // Native artifacts must preserve the read-only fleet discovery contract,
    // not just expose the tool name. This local smoke has no configured routes.
    const discoveryTool = tools.find((tool) => tool.name === 'machine.devices');
    assert.equal(discoveryTool.annotations?.readOnlyHint, true);
    assert.equal(discoveryTool.annotations?.destructiveHint, false);
    assert.equal(discoveryTool.annotations?.idempotentHint, true);
    assert.equal(discoveryTool.annotations?.openWorldHint, false);

    const discovery = await mcp(url, {
      jsonrpc: '2.0', id: 40, method: 'tools/call',
      params: { name: 'machine.devices', arguments: {} },
    }, init.sessionId);
    const inventory = requireToolContent(discovery, 40);
    assert.equal(inventory.inventory, 'ready');
    assert.equal(inventory.selection, 'explicit_device_id');
    assert.deepEqual(
      inventory.devices.map(({ device_id, route, route_eligibility }) =>
        [device_id, route, route_eligibility]),
      [['ci-native-gateway', 'local', 'local']],
    );
    assert.equal(JSON.stringify(inventory).includes(binary), false);

    const invalidDiscovery = await mcp(url, {
      jsonrpc: '2.0', id: 41, method: 'tools/call',
      params: { name: 'machine.devices', arguments: { device_id: 'ci-native-gateway' } },
    }, init.sessionId);
    assert.equal(requireRpcError(invalidDiscovery, 41).code, -32602);

    // The release must preserve the default raw-shell boundary.
    const denied = await mcp(url, {
      jsonrpc: '2.0', id: 30, method: 'tools/call',
      params: {
        name: 'machine.run',
        arguments: { device_id: 'ci-native-gateway', command: 'printf denied' },
      },
    }, init.sessionId);
    const denial = requireRpcError(denied, 30);
    assert.equal(denial.code, -32003, 'default policy must reject raw shell');
    assert.equal(denial.data?.code, 'POLICY_DENIED');

    const run = await mcp(url, {
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'machine.run',
        arguments: {
          device_id: 'ci-native-gateway',
          session_id: 'ci-native-session',
          execution_mode: 'exec',
          executable: process.execPath,
          argv: ['-e', 'process.stdout.write("ci-native-ok")'],
        },
      },
    }, init.sessionId);
    const result = requireToolContent(run, 3);
    assert.equal(result.status, 'exited');
    assert.equal(result.exit_code, 0);
    assert.equal(result.stdout, 'ci-native-ok');
    assert.equal(result.device_id, 'ci-native-gateway');
    assert.equal(result.session_id, 'ci-native-session');
    assert.match(result.job_id, /^job_[0-9a-f]{32}$/);

    const healthResponse = await fetch(healthUrl);
    assert.equal(healthResponse.status, 200);
    const health = await healthResponse.json();
    assert.equal(health.status, 'healthy');
    assert.equal(health.runtime.execution_mode, 'native');
    assert.equal(health.runtime.native.configured, true);
    assert.equal(health.runtime.native.available, true);
    assert.equal(JSON.stringify(health).includes(binary), false);

    return {
      event: 'commander.ci.native_gateway_smoke',
      result: 'pass',
      execution_mode: health.runtime.execution_mode,
      tool_count: tools.length,
    };
  } finally {
    await gateway.close();
    await fs.rm(cwd, { recursive: true, force: true });
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isMain) {
  try {
    const result = await runNativeGatewaySmoke(process.argv[2]);
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    process.stderr.write(`native gateway smoke failed: ${error.message}\n`);
    process.exitCode = 1;
  }
}
