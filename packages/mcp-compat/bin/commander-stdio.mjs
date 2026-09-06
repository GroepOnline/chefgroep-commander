#!/usr/bin/env node
// New first-party stdio facade for an existing Commander machine.* HTTP gateway.
// This does not implement donor tools, own execution state, or start a service.
import { readFile } from 'node:fs/promises';
import { HttpMcpClient } from '../src/loopback-client.mjs';

const MAX_INPUT_BYTES = 1024 * 1024;
const MAX_QUEUED_MESSAGES = 32;
let client;
let ending = false;
let failed = false;
let queue = [];
let buffer = Buffer.alloc(0);
let pumping = false;
let exitTimer;

function fail(code) {
  if (failed) return;
  failed = true;
  ending = true;
  queue = [];
  client?.close();
  process.stderr.write(`commander-stdio: ${code}\n`);
  process.exitCode = 1;
  process.stdin.destroy();
  clearTimeout(exitTimer);
  exitTimer = setTimeout(() => process.exit(1), 250);
  exitTimer.unref();
}

async function output(message) {
  if (failed) return;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('stdout_timeout')), 2000);
    process.stdout.write(JSON.stringify(message) + '\n', (error) => {
      clearTimeout(timer);
      error ? reject(error) : resolve();
    });
  });
}

function rpcError(id, code, category) {
  return { jsonrpc: '2.0', id, error: { code, message: category, data: { code: category } } };
}

async function forward(line) {
  let message;
  try { message = JSON.parse(line.toString('utf8')); }
  catch { await output(rpcError(null, -32700, 'stdio_parse_error')); return; }
  const valid = message && typeof message === 'object' && !Array.isArray(message) &&
    message.jsonrpc === '2.0' && typeof message.method === 'string' &&
    (!Object.hasOwn(message, 'id') || message.id === null || typeof message.id === 'string' ||
      (typeof message.id === 'number' && Number.isFinite(message.id))) &&
    (!Object.hasOwn(message, 'params') || (message.params !== null && typeof message.params === 'object'));
  if (!valid) { await output(rpcError(null, -32600, 'stdio_invalid_request')); return; }
  const notification = !Object.hasOwn(message, 'id');
  let timeoutMs = 10_000;
  if (message.method === 'tools/call' && message.params?.name === 'machine.task') {
    const requested = message.params.arguments?.timeout_ms ?? 60_000;
    // Transport allowance does not expand the gateway's task/policy budget.
    timeoutMs = Number.isInteger(requested) && requested > 0 && requested <= 300_000
      ? requested + 5000 : 305_000;
  }
  try {
    // Shared transport retains the numeric RPC error but strips untrusted error
    // text/data, including configured-token reflection, before stdout forwarding.
    if (message.method === 'initialize') client.resetSession();
    const response = await client.request(message, { timeoutMs });
    if (!notification) await output(response);
  } catch (error) {
    if (!notification) await output(rpcError(message.id, -32000, error.code || 'http_transport_failed'));
  }
}

async function pump() {
  if (pumping) return;
  pumping = true;
  try {
    while (queue.length && !failed) await forward(queue.shift());
  } catch { fail('stdio_output_failed'); }
  finally {
    pumping = false;
    if (ending && !queue.length) {
      client?.close();
      clearTimeout(exitTimer);
    }
  }
}

async function main() {
  if (process.argv.length === 3 && process.argv[2] === '--version') {
    const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
    process.stdout.write(`commander-stdio ${pkg.version}\n`);
    return;
  }
  if (process.argv.length !== 2) { fail('unsupported_arguments'); return; }
  try { client = new HttpMcpClient(process.env.COMMANDER_MCP_URL); }
  catch (error) { fail(error.code || 'commander_url_invalid'); return; }
  process.stdout.on('error', () => fail('stdio_output_failed'));
  process.stdin.on('error', () => fail('stdio_input_failed'));
  process.stdin.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (;;) {
      const newline = buffer.indexOf(10);
      if (newline < 0) break;
      if (newline > MAX_INPUT_BYTES) { fail('stdio_input_too_large'); return; }
      const line = buffer.subarray(0, newline);
      buffer = Buffer.from(buffer.subarray(newline + 1));
      if (line.length) queue.push(line);
      if (queue.length > MAX_QUEUED_MESSAGES) { fail('stdio_queue_full'); return; }
    }
    if (buffer.length > MAX_INPUT_BYTES) { fail('stdio_input_too_large'); return; }
    void pump();
  });
  process.stdin.on('end', () => {
    ending = true;
    if (buffer.length) { fail('stdio_truncated_input'); return; }
    exitTimer = setTimeout(() => fail('stdio_shutdown_timeout'), 2000);
    void pump();
  });
  for (const signal of ['SIGTERM', 'SIGINT'])
    process.once(signal, () => fail('stdio_interrupted'));
}

main().catch(() => fail('stdio_startup_failed'));
