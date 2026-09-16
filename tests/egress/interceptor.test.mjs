import assert from 'node:assert/strict';
import http from 'node:http';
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
  assert.equal(seen.some((e) => e.host === '127.0.0.1'), true);
});

test('interceptor rejects unexpected public hosts', async () => {
  await assert.rejects(
    () => fetch('https://example.com/'),
    /unexpected egress/,
  );
});

test('first-party telemetry does not grant tests live network access', async () => {
  for (const host of ['k.chefgroep.online', 'ingest.sentry.io']) {
    await assert.rejects(() => fetch(`https://${host}/`), /unexpected egress/);
  }
});
