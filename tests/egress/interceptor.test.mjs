import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import net, { connect as namedConnect } from 'node:net';
import { request as namedHttpsRequest } from 'node:https';
import { capturedConnect } from './fixtures/captured-net-connect.mjs';
import test from 'node:test';
import { seen } from './interceptor.mjs';

test('interceptor allows localhost and records it', async () => {
  const server = http.createServer((_req, res) => {
    res.end('ok');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const res = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'ok');
  server.close();
  assert.equal(
    seen.some((e) => e.host === '127.0.0.1'),
    true
  );
});

test('interceptor rejects unexpected public hosts', async () => {
  await assert.rejects(() => fetch('https://example.com/'), /unexpected egress/);
});

test('first-party telemetry does not grant tests live network access', async () => {
  for (const host of ['k.chefgroep.online', 'ingest.sentry.io']) {
    await assert.rejects(() => fetch(`https://${host}/`), /unexpected egress/);
  }
});

test('hostless alternate transports are recorded and rejected before connecting', async (t) => {
  const previous = process.env.COMMANDER_EGRESS_MODE;
  process.env.COMMANDER_EGRESS_MODE = 'strict';
  t.after(() => {
    if (previous === undefined) delete process.env.COMMANDER_EGRESS_MODE;
    else process.env.COMMANDER_EGRESS_MODE = previous;
  });

  const forbidden = [
    [() => http.request({ socketPath: '/tmp/commander-egress.sock', path: '/' }), 'unix-socket'],
    [
      () => http.request({ host: 'localhost', socketPath: '/tmp/commander-egress.sock' }),
      'unix-socket',
    ],
    [
      () => http.request('http://localhost/', { socketPath: '/tmp/commander-egress.sock' }),
      'unix-socket',
    ],
    [() => http.request('http://example.net/', { host: 'localhost' }), 'example.net'],
    [() => https.request('https://example.net/', { host: 'localhost' }), 'example.net'],
    [() => http.request(new URL('http://example.net/'), { host: 'localhost' }), 'example.net'],
    [
      () => http.request('http://localhost/', { hostname: undefined, host: 'example.net' }),
      'example.net',
    ],
    [
      () => https.request('https://localhost/', { hostname: undefined, host: 'example.net' }),
      'example.net',
    ],
    [
      () => https.request('https://localhost/', { hostname: '', host: 'example.net' }),
      'example.net',
    ],
    [
      () =>
        http.request({
          createConnection: () => {
            throw new Error('must not connect');
          },
        }),
      'custom-connection',
    ],
    [() => http.request({ agent: new http.Agent(), host: 'localhost' }), 'custom-connection'],
    [
      () =>
        https.request({
          createConnection: () => {
            throw new Error('must not connect');
          },
        }),
      'custom-connection',
    ],
    [() => net.connect({ path: '/tmp/commander-egress.sock' }), 'unix-socket'],
    [() => net.connect('/tmp/commander-egress.sock'), 'unix-socket'],
    [() => net.createConnection({ path: '/tmp/commander-egress.sock' }), 'unix-socket'],
    [() => net.connect(443, 'example.net'), 'example.net'],
    [
      () =>
        http.request({
          host: 'localhost',
          lookup: () => {
            throw new Error('must not resolve');
          },
        }),
      'custom-connection',
    ],
  ];
  for (const [invoke, destination] of forbidden) {
    const prior = seen.length;
    assert.throws(invoke, /unexpected egress/, destination);
    assert.equal(seen.length, prior + 1);
    assert.equal(seen.at(-1).host, destination);
  }
  const prev = seen.length;
  await assert.rejects(
    () =>
      fetch('http://localhost/', {
        dispatcher: {
          dispatch: () => {
            throw new Error('must not dispatch');
          },
        },
      }),
    /unexpected egress/
  );
  assert.equal(seen.length, prev + 1);
  assert.equal(seen.at(-1).host, 'custom-connection');
  const ordinary = http.request({ path: '/', port: 1 });
  ordinary.on('error', () => {});
  ordinary.destroy();
  assert.equal(seen.at(-1).host, 'localhost', 'hostless TCP defaults to localhost');
});

test('named built-in imports enforce the same destination policy', () => {
  assert.throws(() => namedConnect({ port: 443, host: 'example.net' }), /unexpected egress/);
  assert.throws(() => namedHttpsRequest('https://example.net/'), /unexpected egress/);
});

test('captured original net exports still check normalized Socket arguments', () => {
  assert.throws(
    () =>
      capturedConnect({
        port: 443,
        host: 'localhost',
        lookup() {
          throw new Error('lookup must never execute');
        },
      }),
    /unexpected egress.*custom-connection/
  );
});

test('Socket calls reject custom lookup and array option smuggling', () => {
  const socket = new net.Socket();
  try {
    assert.throws(
      () =>
        socket.connect({
          port: 443,
          host: 'localhost',
          lookup() {
            throw new Error('lookup must never execute');
          },
        }),
      /unexpected egress.*custom-connection/
    );
    const arrayOptions = [{ host: 'localhost' }];
    arrayOptions.port = 443;
    arrayOptions.host = 'example.net';
    assert.throws(() => socket.connect(arrayOptions), /unexpected egress.*example.net/);
  } finally {
    socket.destroy();
  }
});

test('non-enumerable hostname overrides cannot conceal URL destinations', () => {
  const options = Object.defineProperty({ host: 'localhost' }, 'hostname', {
    value: undefined,
    enumerable: false,
  });
  assert.throws(
    () => https.request('https://example.net/', options),
    /unexpected egress.*example.net/
  );
});

test('numeric string ports retain loopback TCP behavior', async (t) => {
  const server = net.createServer((socket) => socket.end());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const socket = net.connect(String(server.address().port), '127.0.0.1');
  t.after(() => socket.destroy());
  await new Promise((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('error', reject);
  });
  socket.destroy();
});
