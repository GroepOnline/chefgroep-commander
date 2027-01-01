import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_MCP_BATCH_CONCURRENCY,
  createKeyedSerializer,
  executeMcpBatch,
  mcpBatchIdempotencyKey,
  normalizeBatchConcurrency,
} from '../../packages/gateway/src/mcp-batch.mjs';
import { createGateway } from '../../packages/gateway/src/server.mjs';
import { RemoteDeviceRouter } from '../../packages/gateway/src/remote-router.mjs';
import { Policy } from '../../packages/policy/src/index.js';

const TEST_TOKEN = 'batch-test-token';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test('normalizeBatchConcurrency defaults to 8 and rejects invalid values at gateway creation', () => {
  assert.equal(DEFAULT_MCP_BATCH_CONCURRENCY, 8);
  assert.equal(normalizeBatchConcurrency(undefined), 8);
  assert.equal(normalizeBatchConcurrency(1), 1);
  assert.equal(normalizeBatchConcurrency(4), 4);
  assert.equal(normalizeBatchConcurrency(16), 16);

  for (const invalid of [
    0,
    -1,
    -8,
    1.5,
    Number.NaN,
    Number.POSITIVE_INFINITY,
    '4',
    null,
    true,
    {},
  ]) {
    assert.throws(
      () => normalizeBatchConcurrency(invalid),
      /batchConcurrency must be a positive integer/,
      `expected normalizeBatchConcurrency(${String(invalid)}) to throw`
    );
    assert.throws(
      () => createGateway({ deviceId: 'dev-invalid-conc', batchConcurrency: invalid }),
      /batchConcurrency must be a positive integer/,
      `expected createGateway({ batchConcurrency: ${String(invalid)} }) to throw`
    );
  }
});

test('executeMcpBatch executes initialize strictly before any sibling request begins', async () => {
  const events = [];
  let initFinished = false;
  const initItem = { jsonrpc: '2.0', id: 'init', method: 'initialize' };
  const siblingItems = [
    { jsonrpc: '2.0', id: 'req-1', method: 'ping' },
    { jsonrpc: '2.0', id: 'req-2', method: 'ping' },
    { jsonrpc: '2.0', id: 'req-3', method: 'ping' },
  ];
  // Put initialize after a sibling in the raw input to verify ordering too.
  const items = [siblingItems[0], initItem, siblingItems[1], siblingItems[2]];

  const replies = await executeMcpBatch({
    items,
    initializeMessage: initItem,
    concurrency: 4,
    processItem: async (item) => {
      events.push(`start:${item.id}`);
      if (item === initItem) {
        await sleep(30);
        initFinished = true;
        events.push(`end:${item.id}`);
        return { jsonrpc: '2.0', id: item.id, result: { ok: true } };
      }
      assert.equal(initFinished, true, `sibling ${item.id} started before initialize completed`);
      await sleep(5);
      events.push(`end:${item.id}`);
      return { jsonrpc: '2.0', id: item.id, result: { ok: true } };
    },
  });

  assert.equal(events[0], 'start:init');
  assert.equal(events[1], 'end:init');
  assert.deepEqual(
    replies.map((r) => r.id),
    ['init', 'req-1', 'req-2', 'req-3']
  );
});

test('executeMcpBatch bounds concurrency across 16 slow requests and preserves deterministic order', async () => {
  const cap = 4;
  let inFlight = 0;
  let peakInFlight = 0;
  const items = Array.from({ length: 16 }, (_, idx) => ({
    jsonrpc: '2.0',
    id: `item-${idx}`,
    method: 'tools/call',
    // Reverse delays so later items complete faster than earlier items.
    delayMs: 35 - (idx % 4) * 8,
  }));

  const replies = await executeMcpBatch({
    items,
    concurrency: cap,
    processItem: async (item) => {
      inFlight += 1;
      if (inFlight > peakInFlight) peakInFlight = inFlight;
      await sleep(item.delayMs);
      inFlight -= 1;
      return { jsonrpc: '2.0', id: item.id, result: { id: item.id } };
    },
  });

  assert.equal(inFlight, 0);
  assert.ok(peakInFlight > 1, `expected parallel execution, saw peakInFlight=${peakInFlight}`);
  assert.ok(peakInFlight <= cap, `expected peakInFlight <= ${cap}, saw ${peakInFlight}`);
  assert.deepEqual(
    replies.map((r) => r.id),
    items.map((item) => item.id)
  );
});

test('executeMcpBatch isolates unexpected worker errors without cancelling siblings or leaking details', async () => {
  const items = [
    { jsonrpc: '2.0', id: 'ok-1', method: 'ping' },
    { jsonrpc: '2.0', id: 'boom-2', method: 'tools/call' },
    { jsonrpc: '2.0', id: 'invalid-3', method: 'bad' },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 'ok-4', method: 'ping' },
  ];

  const replies = await executeMcpBatch({
    items,
    concurrency: 4,
    processItem: async (item) => {
      await sleep(10);
      if (item.id === 'boom-2') {
        throw new Error('sensitive /etc/secret internal failure');
      }
      if (item.id === 'invalid-3') {
        return { jsonrpc: '2.0', id: item.id, error: { code: -32600, message: 'Invalid Request' } };
      }
      if (!Object.prototype.hasOwnProperty.call(item, 'id')) {
        return null;
      }
      return { jsonrpc: '2.0', id: item.id, result: { ok: true } };
    },
  });

  assert.deepEqual(
    replies.map((r) => r.id),
    ['ok-1', 'boom-2', 'invalid-3', 'ok-4']
  );
  assert.equal(replies[0].result.ok, true);
  assert.equal(replies[1].error.code, -32603);
  assert.equal(replies[1].error.message, 'Internal error');
  assert.equal(JSON.stringify(replies[1]).includes('sensitive'), false);
  assert.equal(replies[2].error.code, -32600);
  assert.equal(replies[3].result.ok, true);
});

test('executeMcpBatch serializes same-key machine.run items while running distinct keys concurrently', async () => {
  assert.equal(
    mcpBatchIdempotencyKey(
      {
        jsonrpc: '2.0',
        id: '1',
        method: 'tools/call',
        params: { name: 'machine.run', arguments: { idempotency_key: 'k1', request_id: 'r1' } },
      },
      { kind: 'oauth', principal: { id: 'usr-1' } }
    ),
    'usr-1:idempotency:k1'
  );
  assert.equal(
    mcpBatchIdempotencyKey({
      jsonrpc: '2.0',
      id: '2',
      method: 'tools/call',
      params: { name: 'machine.run', arguments: { request_id: 'r2' } },
    }),
    'request:r2'
  );
  assert.equal(
    mcpBatchIdempotencyKey({
      jsonrpc: '2.0',
      id: '3',
      method: 'tools/call',
      params: { name: 'machine.job', arguments: { idempotency_key: 'k1' } },
    }),
    null
  );

  const events = [];
  let inFlight = 0;
  let peakInFlight = 0;
  let sameKeyInFlight = 0;
  let peakSameKeyInFlight = 0;

  const items = [
    {
      jsonrpc: '2.0',
      id: 'a-1',
      method: 'tools/call',
      params: { name: 'machine.run', arguments: { idempotency_key: 'shared' } },
    },
    {
      jsonrpc: '2.0',
      id: 'a-2',
      method: 'tools/call',
      params: { name: 'machine.run', arguments: { idempotency_key: 'shared' } },
    },
    {
      jsonrpc: '2.0',
      id: 'b-1',
      method: 'tools/call',
      params: { name: 'machine.run', arguments: { idempotency_key: 'other' } },
    },
    {
      jsonrpc: '2.0',
      id: 'a-3',
      method: 'tools/call',
      params: { name: 'machine.run', arguments: { idempotency_key: 'shared' } },
    },
  ];

  const serializer = createKeyedSerializer();
  const replies = await executeMcpBatch({
    items,
    concurrency: 4,
    keySerializer: serializer,
    processItem: async (item) => {
      inFlight += 1;
      if (inFlight > peakInFlight) peakInFlight = inFlight;
      const isShared = item.params.arguments.idempotency_key === 'shared';
      if (isShared) {
        sameKeyInFlight += 1;
        if (sameKeyInFlight > peakSameKeyInFlight) peakSameKeyInFlight = sameKeyInFlight;
      }
      events.push(`start:${item.id}`);
      await sleep(25);
      events.push(`end:${item.id}`);
      if (isShared) sameKeyInFlight -= 1;
      inFlight -= 1;
      return { jsonrpc: '2.0', id: item.id, result: { id: item.id } };
    },
  });

  assert.equal(peakSameKeyInFlight, 1, 'same-key items must never overlap');
  assert.ok(peakInFlight > 1, 'distinct-key items must still run concurrently');
  assert.deepEqual(
    replies.map((r) => r.id),
    ['a-1', 'a-2', 'b-1', 'a-3']
  );
  assert.ok(events.indexOf('end:a-1') < events.indexOf('start:a-2'));
  assert.ok(events.indexOf('end:a-2') < events.indexOf('start:a-3'));
});

test('POST /mcp runs 16 remote batch calls within batchConcurrency cap in deterministic order and deduplicates remote init', async (t) => {
  let remoteInits = 0;
  let inFlight = 0;
  let peakInFlight = 0;

  const router = new RemoteDeviceRouter({
    routes: { 'peer-a': 'https://peer-a.private.example' },
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(String(init?.body || '{}'));
      if (body.method === 'initialize') {
        remoteInits += 1;
        await sleep(20);
        return new Response(
          JSON.stringify({
            jsonrpc: '2.0',
            id: body.id,
            result: {
              protocolVersion: '2025-06-18',
              capabilities: { tools: {} },
              serverInfo: { name: 'mock-peer', version: '1.0.0' },
            },
          }),
          {
            status: 200,
            headers: {
              'content-type': 'application/json',
              'mcp-session-id': 'peer-sid-1',
              'mcp-protocol-version': '2025-06-18',
            },
          }
        );
      }

      inFlight += 1;
      if (inFlight > peakInFlight) peakInFlight = inFlight;
      const idx = Number(String(body.id).replace('call-', '')) || 0;
      await sleep(30 - (idx % 4) * 5);
      inFlight -= 1;

      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: body.id,
          result: {
            content: [{ type: 'text', text: `done:${body.id}` }],
            structuredContent: { ok: true, id: body.id },
          },
        }),
        {
          status: 200,
          headers: {
            'content-type': 'application/json',
            'mcp-session-id': 'peer-sid-1',
          },
        }
      );
    },
  });
  const gw = createGateway({
    deviceId: 'gw-local',
    bearerToken: TEST_TOKEN,
    remoteRouter: router,
    batchConcurrency: 4,
  });
  const { url } = await gw.listen();
  t.after(() => gw.close());

  const initRes = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${TEST_TOKEN}`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 'init',
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'batch-test', version: '1.0' },
      },
    }),
  });
  assert.equal(initRes.status, 200);
  const sessionId = initRes.headers.get('mcp-session-id');
  assert.ok(sessionId);

  const batch = Array.from({ length: 16 }, (_, idx) => ({
    jsonrpc: '2.0',
    id: `call-${idx}`,
    method: 'tools/call',
    params: {
      name: 'machine.run',
      arguments: {
        device_id: 'peer-a',
        session_id: `sess-${idx}`,
        command: `echo ${idx}`,
      },
    },
  }));

  const batchRes = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${TEST_TOKEN}`,
      'mcp-session-id': sessionId,
      'mcp-protocol-version': '2025-03-26',
    },
    body: JSON.stringify(batch),
  });
  assert.equal(batchRes.status, 200);
  const replies = await batchRes.json();

  assert.equal(remoteInits, 1, 'RemoteDeviceRouter.#ensureSession must deduplicate parallel init');
  assert.ok(peakInFlight > 1, `expected parallel execution, saw peakInFlight=${peakInFlight}`);
  assert.ok(peakInFlight <= 4, `expected peakInFlight <= 4, saw ${peakInFlight}`);
  assert.deepEqual(
    replies.map((r) => r.id),
    batch.map((item) => item.id)
  );
  assert.ok(replies.every((r) => r.result?.structuredContent?.ok === true));
});

test('POST /mcp batch isolates failing RPC items and duplicate initialize while preserving single-item and notification-only behavior', async (t) => {
  const remoteRouter = {
    size: 1,
    has: (deviceId) => {
      if (deviceId === 'peer-boom') {
        throw new Error('secret-internal-stack-path');
      }
      return deviceId === 'peer-ok';
    },
    forward: async (deviceId, msg) => {
      await sleep(15);
      return {
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          content: [{ type: 'text', text: `ok:${msg.id}` }],
          structuredContent: { ok: true, device_id: deviceId },
        },
      };
    },
  };

  const gw = createGateway({
    deviceId: 'gw-isolate',
    bearerToken: TEST_TOKEN,
    remoteRouter,
    batchConcurrency: 4,
  });
  const { url } = await gw.listen();
  t.after(() => gw.close());

  // Batch with initialize + duplicate initialize + invalid request + throwing RPC + valid calls.
  const initBatchRes = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${TEST_TOKEN}`,
    },
    body: JSON.stringify([
      {
        jsonrpc: '2.0',
        id: 'init-1',
        method: 'initialize',
        params: {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'batch-client', version: '1.0' },
        },
      },
      {
        jsonrpc: '2.0',
        id: 'init-dup',
        method: 'initialize',
        params: { protocolVersion: '2025-03-26', capabilities: {} },
      },
      { jsonrpc: '2.0', id: null, method: 'ping' },
      {
        jsonrpc: '2.0',
        id: 'fail-rpc',
        method: 'tools/call',
        params: {
          name: 'machine.run',
          arguments: { device_id: 'peer-boom', session_id: 's1', command: 'echo err' },
        },
      },
      {
        jsonrpc: '2.0',
        id: 'ok-rpc',
        method: 'tools/call',
        params: {
          name: 'machine.run',
          arguments: { device_id: 'peer-ok', session_id: 's2', command: 'echo ok' },
        },
      },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
    ]),
  });

  assert.equal(initBatchRes.status, 200);
  const sessionId = initBatchRes.headers.get('mcp-session-id');
  assert.ok(sessionId);
  const replies = await initBatchRes.json();

  assert.deepEqual(
    replies.map((r) => r.id),
    ['init-1', 'init-dup', null, 'fail-rpc', 'ok-rpc']
  );
  assert.equal(replies[0].result.protocolVersion, '2025-03-26');
  assert.equal(replies[1].error.code, -32600);
  assert.match(replies[1].error.message, /Only one initialize request/);
  assert.equal(replies[2].error.code, -32600);
  assert.equal(replies[3].error.code, -32603);
  assert.equal(replies[3].error.message, 'Internal error');
  assert.equal(JSON.stringify(replies[3]).includes('secret-internal-stack-path'), false);
  assert.equal(replies[4].result.structuredContent.ok, true);

  // Single-item payload (!isBatch) still returns a JSON object, not an array.
  const singleRes = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${TEST_TOKEN}`,
      'mcp-session-id': sessionId,
      'mcp-protocol-version': '2025-03-26',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 'single-ping', method: 'ping' }),
  });
  assert.equal(singleRes.status, 200);
  const singleBody = await singleRes.json();
  assert.equal(Array.isArray(singleBody), false);
  assert.equal(singleBody.id, 'single-ping');

  // Notification-only batch still returns 202 with Mcp-Session-Id.
  const notifRes = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${TEST_TOKEN}`,
      'mcp-session-id': sessionId,
      'mcp-protocol-version': '2025-03-26',
    },
    body: JSON.stringify([{ jsonrpc: '2.0', method: 'notifications/initialized' }]),
  });
  assert.equal(notifRes.status, 202);
  assert.equal(notifRes.headers.get('mcp-session-id'), sessionId);
  assert.equal(await notifRes.text(), '');
});

test('POST /mcp concurrent batch with repeated machine.run idempotency keys executes once and returns cached/conflict replies', async (t) => {
  const cwd = await fs.mkdtemp(path.join(os.tmpdir(), 'commander-batch-idem-'));
  t.after(() => fs.rm(cwd, { recursive: true, force: true }));

  const marker = path.join(cwd, 'idem-count.txt');
  const reqIdMarker = path.join(cwd, 'reqid-count.txt');
  const crossReqMarker = path.join(cwd, 'cross-req-count.txt');
  const deviceId = 'gw-batch-idem';

  const gw = createGateway({
    deviceId,
    cwd,
    bearerToken: TEST_TOKEN,
    allowedDirectories: [cwd],
    taskPolicy: Policy.trusted({ allowedDirectories: [cwd], capabilities: ['process.shell'] }),
    batchConcurrency: 4,
  });
  const { url } = await gw.listen();
  t.after(() => gw.close());

  const initRes = await fetch(url, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${TEST_TOKEN}`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 'init',
      method: 'initialize',
      params: {
        protocolVersion: '2025-03-26',
        capabilities: {},
        clientInfo: { name: 'batch-idem-test', version: '1.0' },
      },
    }),
  });
  assert.equal(initRes.status, 200);
  const sessionId = initRes.headers.get('mcp-session-id');
  assert.ok(sessionId);

  await fs.writeFile(
    path.join(cwd, 'slow-marker.cjs'),
    [
      "const fs = require('node:fs');",
      'setTimeout(() => {',
      "  fs.appendFileSync(process.argv[2], 'x');",
      '  process.stdout.write(process.argv[3]);',
      '}, 60);',
      '',
    ].join('\n'),
    'utf8'
  );

  const batchHeaders = {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    authorization: `Bearer ${TEST_TOKEN}`,
    'mcp-session-id': sessionId,
    'mcp-protocol-version': '2025-03-26',
  };

  const idemCmd = 'node slow-marker.cjs idem-count.txt ok-idem';
  const reqIdCmd = 'node slow-marker.cjs reqid-count.txt ok-reqid';

  const batchRes = await fetch(url, {
    method: 'POST',
    headers: batchHeaders,
    body: JSON.stringify([
      {
        jsonrpc: '2.0',
        id: 'idem-1',
        method: 'tools/call',
        params: {
          name: 'machine.run',
          arguments: {
            device_id: deviceId,
            session_id: 's-idem',
            command: idemCmd,
            request_id: 'req-a',
            idempotency_key: 'dup-key-1',
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 'idem-2',
        method: 'tools/call',
        params: {
          name: 'machine.run',
          arguments: {
            device_id: deviceId,
            session_id: 's-idem',
            command: idemCmd,
            request_id: 'req-b',
            idempotency_key: 'dup-key-1',
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 'idem-conflict',
        method: 'tools/call',
        params: {
          name: 'machine.run',
          arguments: {
            device_id: deviceId,
            session_id: 's-idem',
            command: 'printf different',
            request_id: 'req-c',
            idempotency_key: 'dup-key-1',
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 'reqid-1',
        method: 'tools/call',
        params: {
          name: 'machine.run',
          arguments: {
            device_id: deviceId,
            session_id: 's-reqid',
            command: reqIdCmd,
            request_id: 'same-req-id',
          },
        },
      },
      {
        jsonrpc: '2.0',
        id: 'reqid-2',
        method: 'tools/call',
        params: {
          name: 'machine.run',
          arguments: {
            device_id: deviceId,
            session_id: 's-reqid',
            command: reqIdCmd,
            request_id: 'same-req-id',
          },
        },
      },
    ]),
  });

  assert.equal(batchRes.status, 200);
  const replies = await batchRes.json();
  assert.deepEqual(
    replies.map((r) => r.id),
    ['idem-1', 'idem-2', 'idem-conflict', 'reqid-1', 'reqid-2']
  );

  // Command with dup-key-1 must have executed exactly once.
  assert.equal(await fs.readFile(marker, 'utf8'), 'x');
  assert.equal(replies[0].result.structuredContent.stdout, 'ok-idem');
  assert.equal(replies[0].result._meta.request_identity.from_cache, false);
  assert.equal(replies[1].result.structuredContent.stdout, 'ok-idem');
  assert.equal(replies[1].result._meta.request_identity.from_cache, true);
  assert.equal(replies[2].error.code, -32602);
  assert.equal(replies[2].error.data.code, 'IDEMPOTENCY_CONFLICT');

  // Command with repeated request_id (no idempotency_key) must also execute once.
  assert.equal(await fs.readFile(reqIdMarker, 'utf8'), 'x');
  assert.equal(replies[3].result.structuredContent.stdout, 'ok-reqid');
  assert.equal(replies[3].result._meta.request_identity.from_cache, false);
  assert.equal(replies[4].result.structuredContent.stdout, 'ok-reqid');
  assert.equal(replies[4].result._meta.request_identity.from_cache, true);

  // Separate concurrent POST /mcp requests sharing an idempotency_key must also execute once.
  const crossCmd = 'node slow-marker.cjs cross-req-count.txt ok-cross';
  const [resA, resB] = await Promise.all([
    fetch(url, {
      method: 'POST',
      headers: batchHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'cross-1',
        method: 'tools/call',
        params: {
          name: 'machine.run',
          arguments: {
            device_id: deviceId,
            session_id: 's-cross',
            command: crossCmd,
            request_id: 'cross-req-1',
            idempotency_key: 'cross-key-1',
          },
        },
      }),
    }),
    fetch(url, {
      method: 'POST',
      headers: batchHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 'cross-2',
        method: 'tools/call',
        params: {
          name: 'machine.run',
          arguments: {
            device_id: deviceId,
            session_id: 's-cross',
            command: crossCmd,
            request_id: 'cross-req-2',
            idempotency_key: 'cross-key-1',
          },
        },
      }),
    }),
  ]);
  const [bodyA, bodyB] = await Promise.all([resA.json(), resB.json()]);
  assert.equal(await fs.readFile(crossReqMarker, 'utf8'), 'x');
  assert.equal(bodyA.result.structuredContent.stdout, 'ok-cross');
  assert.equal(bodyB.result.structuredContent.stdout, 'ok-cross');
  const fromCacheFlags = [
    bodyA.result._meta.request_identity.from_cache,
    bodyB.result._meta.request_identity.from_cache,
  ].sort();
  assert.deepEqual(fromCacheFlags, [false, true]);
});
