import assert from 'node:assert/strict';
import os from 'node:os';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { createGateway } from '../../packages/gateway/src/server.mjs';
import { RemoteDeviceRouter } from '../../packages/gateway/src/remote-router.mjs';

test('a delayed 404 reuses the replacement already installed by another call', async () => {
  const blocked = Promise.withResolvers();
  const release = Promise.withResolvers();
  const used = [];
  let initialized = 0;
  const router = new RemoteDeviceRouter({
    routes: { dev_remote: 'https://remote.example' },
    fetchImpl: async (_url, options) => {
      const { id, method } = JSON.parse(options.body);
      if (method === 'initialize') {
        return Response.json(
          { result: {} },
          { headers: { 'mcp-session-id': 'session-' + ++initialized } }
        );
      }
      if (method === 'notifications/initialized') {
        return new Response(null, { status: 202 });
      }
      const session = options.headers['mcp-session-id'];
      if (session === 'session-1') {
        if (id === 1) {
          blocked.resolve();
          await release.promise;
        }
        return new Response(null, { status: 404 });
      }
      used.push([id, session]);
      return Response.json({ id, result: {} });
    },
  });
  const ping = (id) => router.forward('dev_remote', { jsonrpc: '2.0', method: 'ping', id });
  const old = ping(1);
  try {
    await blocked.promise;
    await ping(2);
  } finally {
    release.resolve();
  }
  await old;
  assert.deepEqual(used, [
    [2, 'session-2'],
    [1, 'session-2'],
  ]);
  assert.equal(initialized, 2);
});

test('gateway clears sessions and settles every disposer once, even after synchronous failures', async () => {
  const disposed = [];
  const runnerError = new Error('test runner disposal');
  const nativeError = new Error('test native disposal');
  const gateway = createGateway({
    deviceId: 'dev_teardown',
    cwd: os.tmpdir(),
    host: '127.0.0.1',
    taskRunner: {
      dispose() {
        disposed.push('runner');
        throw runnerError;
      },
    },
    nativeRunClient: {
      close() {
        disposed.push('native');
        throw nativeError;
      },
    },
    taskSupervisor: {
      dispose() {
        disposed.push('supervisor');
      },
    },
  });
  try {
    const { url } = await gateway.listen();
    const reply = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
    });
    await reply.json();
    assert.equal(reply.status, 200);
    assert.equal(gateway.sessionCount(), 1);
  } finally {
    const checkFailure = (error) =>
      error instanceof AggregateError &&
      error.errors.length === 2 &&
      error.errors.includes(runnerError) &&
      error.errors.includes(nativeError);
    await assert.rejects(gateway.close(), checkFailure);
    await assert.rejects(gateway.close(), checkFailure);
  }
  assert.deepEqual(disposed, ['runner', 'native', 'supervisor']);
  assert.equal(gateway.sessionCount(), 0);
});

test('gateway does not admit a buffered initialization after close starts', async () => {
  const gateway = createGateway({ deviceId: 'dev_teardown', cwd: os.tmpdir(), host: '127.0.0.1' });
  const req = new PassThrough();
  req.method = 'POST';
  req.url = '/mcp';
  req.headers = { host: '127.0.0.1', 'content-type': 'application/json', accept: 'application/json' };
  req.socket = { localAddress: '127.0.0.1', remoteAddress: '127.0.0.1' };
  const reply = Promise.withResolvers();
  let status;
  gateway.server.emit('request', req, {
    writeHead(code) { status = code; },
    end() { reply.resolve(status); },
  });
  const closed = gateway.close();
  req.end(Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' })));
  await closed;
  assert.equal(await reply.promise, 503);
  assert.equal(gateway.sessionCount(), 0);
});
