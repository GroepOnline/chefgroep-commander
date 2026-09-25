#!/usr/bin/env node
/**
 * Live proof for the authless Commander Cloudflare MCP Worker.
 * Requires the Worker to already be listening. Does not start or deploy it.
 *
 *   node scripts/prove-mcp-cloudflare.mjs
 *   node scripts/prove-mcp-cloudflare.mjs http://127.0.0.1:8788
 */
import net from 'node:net';

const url = new URL(process.argv[2] || process.env.PROVE_MCP_URL || 'http://127.0.0.1:8788');
if (url.protocol !== 'http:' || (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost')) {
  console.error(`refusing non-loopback URL: ${url.href}`);
  process.exit(1);
}
const host = url.hostname === 'localhost' ? '127.0.0.1' : url.hostname;
const port = Number(url.port || 80);
const origin = `${url.protocol}//${host}:${port}`;

function fail(message) {
  console.error(`FAIL ${message}`);
  process.exit(1);
}

function listen(host, listenPort, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host, port: listenPort });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`nothing listening on ${host}:${listenPort}`));
    }, timeoutMs);
    socket.once('connect', () => {
      clearTimeout(timer);
      socket.end();
      resolve();
    });
    socket.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function parseRpc(text, contentType) {
  if ((contentType || '').includes('text/event-stream')) {
    const lines = text
      .split('\n')
      .filter((line) => line.startsWith('data: '))
      .map((line) => line.slice(6));
    if (lines.length === 0) fail(`SSE body had no data: ${text.slice(0, 400)}`);
    return JSON.parse(lines[lines.length - 1]);
  }
  return JSON.parse(text);
}

async function rpc(method, params, id) {
  const response = await fetch(`${origin}/mcp`, {
    method: 'POST',
    headers: {
      host: `${host}:${port}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-03-26',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
  });
  const text = await response.text();
  if (response.status !== 200) fail(`${method} HTTP ${response.status}: ${text.slice(0, 400)}`);
  const message = parseRpc(text, response.headers.get('content-type'));
  if (message.error) fail(`${method} JSON-RPC ${message.error.code}: ${message.error.message}`);
  return message.result;
}

await listen(host, port);
const healthResponse = await fetch(`${origin}/healthz`);
const healthText = await healthResponse.text();
if (healthResponse.status !== 200) fail(`/healthz HTTP ${healthResponse.status}: ${healthText}`);
const health = JSON.parse(healthText);
if (
  health.status !== 'ok' ||
  health.proxies_execution !== false ||
  health.secrets_included !== false
) {
  fail(`/healthz body ${healthText}`);
}

const initialized = await rpc(
  'initialize',
  {
    protocolVersion: '2025-03-26',
    capabilities: {},
    clientInfo: { name: 'prove-mcp-cloudflare', version: '0.2.4' },
  },
  1
);
if (initialized.serverInfo?.name !== 'chefgroep-commander-mcp-cloudflare') {
  fail(`unexpected serverInfo ${JSON.stringify(initialized.serverInfo)}`);
}
if (initialized.protocolVersion !== '2025-03-26') {
  fail(`unexpected protocolVersion ${initialized.protocolVersion}`);
}

const listed = await rpc('tools/list', {}, 2);
const names = (listed.tools || []).map((tool) => tool.name).sort();
const expected = ['commander_health', 'commander_identity', 'gateway_contract', 'local_action'];
if (JSON.stringify(names) !== JSON.stringify(expected)) fail(`tools ${JSON.stringify(names)}`);

const called = await rpc('tools/call', { name: 'gateway_contract', arguments: {} }, 3);
const contractText = called.content?.[0]?.text;
if (typeof contractText !== 'string') fail('gateway_contract missing text content');
const contract = JSON.parse(contractText);
if (contract.host !== '127.0.0.1' || contract.port !== 18791 || contract.loopback_only !== true) {
  fail(`contract bind ${contractText}`);
}
if (
  contract.secrets_included !== false ||
  contract.proxies_execution !== false ||
  contract.public_bind !== false
) {
  fail(`contract safety ${contractText}`);
}
if (
  /token|secret|password|authorization/i.test(contractText.replaceAll('"secrets_included"', ''))
) {
  fail('contract text looks like a secret dump');
}

const action = await rpc(
  'tools/call',
  {
    name: 'local_action',
    arguments: { command: 'printf mcp-did-this' },
  },
  4
);
const actionText = action.content?.[0]?.text;
if (typeof actionText !== 'string') fail('local_action missing text content');
if (!actionText.includes('exit_code: 0') || !actionText.includes('mcp-did-this')) {
  fail(`local_action output ${actionText.slice(0, 200)}`);
}
if (action.isError) fail('local_action returned an error');

const summary = {
  ok: true,
  url: origin,
  listening: `${host}:${port}`,
  health_status: health.status,
  protocol_version: initialized.protocolVersion,
  server: initialized.serverInfo,
  tools: names,
  local_action: {
    exit_code: 0,
    output: 'mcp-did-this',
  },
  gateway: {
    host: contract.host,
    port: contract.port,
    loopback_only: contract.loopback_only,
    proxies_execution: contract.proxies_execution,
  },
};
console.log(JSON.stringify(summary, null, 2));
