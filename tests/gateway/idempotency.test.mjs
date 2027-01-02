import assert from 'node:assert/strict';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createGateway } from '../../packages/gateway/src/server.mjs';
import { Policy } from '../../packages/policy/src/index.js';

async function mcp(url, body, sessionId) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  if (sessionId) headers['Mcp-Session-Id'] = sessionId;
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body) });
  const text = await res.text();
  return { res, json: JSON.parse(text) };
}

async function initialize(url) {
  const init = await mcp(url, {
    jsonrpc: '2.0', id: 1, method: 'initialize', params: {
      protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'idempotency-test', version: '0' },
    },
  });
  return init.res.headers.get('mcp-session-id');
}

function runCall(deviceId, command, identity = {}) {
  return {
    jsonrpc: '2.0', id: Math.floor(Math.random() * 100000), method: 'tools/call', params: {
      name: 'machine.run', arguments: {
        device_id: deviceId,
        session_id: 'idempotency-session',
        command,
        ...identity,
      },
    },
  };
}

test('tools/list advertises machine.run request identity and idempotency fields', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-idem-schema-'));
  const gw = createGateway({ deviceId: 'dev-schema', cwd, allowedDirectories: [cwd] });
  const { url } = await gw.listen();
  try {
    const sid = await initialize(url);
    const listed = await mcp(url, { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }, sid);
    const run = listed.json.result.tools.find((tool) => tool.name === 'machine.run');
    for (const key of ['request_id', 'trace_id', 'idempotency_key', 'parent_request_id', 'audit_correlation_id']) {
      assert.ok(run.inputSchema.properties[key], key);
    }
  } finally {
    await gw.close();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('machine.run semantic retry returns cached result and executes once', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-idem-gw-'));
  const marker = path.join(cwd, 'count.txt');
  const deviceId = 'dev-idem';
  const gw = createGateway({ deviceId, cwd, allowedDirectories: [cwd], taskPolicy: Policy.trusted({ allowedDirectories: [cwd], capabilities: ['process.shell'] }) });
  const { url } = await gw.listen();
  try {
    const sid = await initialize(url);
    const command = `printf x >> ${JSON.stringify(marker)}; printf ok`;
    const first = await mcp(url, runCall(deviceId, command, {
      request_id: 'req-first', idempotency_key: 'idem-once', trace_id: 'trace-a',
    }), sid);
    assert.equal(first.json.result.structuredContent.stdout, 'ok');
    assert.equal(first.json.result._meta.request_identity.from_cache, false);

    const retry = await mcp(url, runCall(deviceId, command, {
      request_id: 'req-retry', idempotency_key: 'idem-once', trace_id: 'trace-b',
    }), sid);
    assert.equal(retry.json.result.structuredContent.stdout, 'ok');
    assert.equal(retry.json.result._meta.request_identity.from_cache, true);
    assert.equal(await fs.readFile(marker, 'utf8'), 'x');
  } finally {
    await gw.close();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('reusing an idempotency key for a different command fails closed', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-idem-conflict-'));
  const deviceId = 'dev-conflict';
  const gw = createGateway({ deviceId, cwd, allowedDirectories: [cwd], taskPolicy: Policy.trusted({ allowedDirectories: [cwd], capabilities: ['process.shell'] }) });
  const { url } = await gw.listen();
  try {
    const sid = await initialize(url);
    const first = await mcp(url, runCall(deviceId, 'printf first', {
      request_id: 'req-one', idempotency_key: 'idem-conflict',
    }), sid);
    assert.equal(first.json.result.structuredContent.stdout, 'first');
    const conflict = await mcp(url, runCall(deviceId, 'printf second', {
      request_id: 'req-two', idempotency_key: 'idem-conflict',
    }), sid);
    assert.equal(conflict.json.error.data.code, 'IDEMPOTENCY_CONFLICT');
  } finally {
    await gw.close();
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('persistent idempotency state prevents re-execution across gateway restart', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-idem-restart-'));
  const persistDir = path.join(cwd, 'state');
  const marker = path.join(cwd, 'restart-count.txt');
  const deviceId = 'dev-restart';
  const command = `printf x >> ${JSON.stringify(marker)}; printf sensitive-output`;
  let gw = createGateway({ deviceId, cwd, persistDir, allowedDirectories: [cwd], taskPolicy: Policy.trusted({ allowedDirectories: [cwd], capabilities: ['process.shell'] }) });
  let listening = await gw.listen();
  try {
    let sid = await initialize(listening.url);
    const first = await mcp(listening.url, runCall(deviceId, command, {
      request_id: 'req-persist', idempotency_key: 'idem-persist',
    }), sid);
    assert.equal(first.json.result.structuredContent.stdout, 'sensitive-output');
    await gw.close();

    gw = createGateway({ deviceId, cwd, persistDir, allowedDirectories: [cwd], taskPolicy: Policy.trusted({ allowedDirectories: [cwd], capabilities: ['process.shell'] }) });
    listening = await gw.listen();
    sid = await initialize(listening.url);
    const retry = await mcp(listening.url, runCall(deviceId, command, {
      request_id: 'req-persist-retry', idempotency_key: 'idem-persist',
    }), sid);
    assert.equal(retry.json.result._meta.request_identity.from_cache, true);
    assert.equal(retry.json.result._meta.request_identity.cache_redacted, true);
    assert.equal(retry.json.result.structuredContent.stdout, '[REDACTED_CACHED_OUTPUT]');
    assert.equal(await fs.readFile(marker, 'utf8'), 'x');
    const persisted = await fs.readFile(path.join(persistDir, 'idempotency.json'), 'utf8');
    assert.equal(persisted.includes('sensitive-output'), false);
  } finally {
    await gw.close().catch(() => {});
    await fs.rm(cwd, { recursive: true, force: true });
  }
});

test('gateway machine.run and close perform zero sync fs calls on idempotency persistence files', async () => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-idem-async-gw-'));
  const persistDir = path.join(cwd, 'state');
  const deviceId = 'dev-async-idem';
  const gw = createGateway({
    deviceId,
    cwd,
    persistDir,
    idempotencyMaxEntries: 3,
    allowedDirectories: [cwd],
    taskPolicy: Policy.trusted({ allowedDirectories: [cwd], capabilities: ['process.shell'] }),
  });
  const { url } = await gw.listen();
  const syncMethods = ['mkdirSync', 'writeFileSync', 'appendFileSync', 'renameSync', 'rmSync', 'existsSync'];
  const originals = Object.fromEntries(syncMethods.map((m) => [m, fsSync[m]]));
  const idemSyncCalls = [];
  try {
    const sid = await initialize(url);
    for (const method of syncMethods) {
      fsSync[method] = (...args) => {
        const target = String(args[0] ?? '');
        if (target.includes('idempotency.json')) {
          idemSyncCalls.push(`${method}(${target})`);
        }
        return originals[method].apply(fsSync, args);
      };
    }
    try {
      // 4 distinct calls with maxEntries=3 (compactThreshold=3) exercise both steady-state WAL appends
      // and the compaction boundary inside machine.run.
      for (let i = 0; i < 4; i += 1) {
        const res = await mcp(
          url,
          runCall(deviceId, `printf run-${i}`, {
            request_id: `req-async-${i}`,
            idempotency_key: `idem-async-${i}`,
          }),
          sid
        );
        assert.equal(res.json.result.structuredContent.stdout, `run-${i}`);
      }
      await gw.close();
    } finally {
      for (const method of syncMethods) {
        fsSync[method] = originals[method];
      }
    }

    assert.deepEqual(idemSyncCalls, []);
    const snapshot = JSON.parse(await fs.readFile(path.join(persistDir, 'idempotency.json'), 'utf8'));
    assert.equal(snapshot.entries.length, 3);
  } finally {
    await gw.close().catch(() => {});
    await fs.rm(cwd, { recursive: true, force: true });
  }
});
