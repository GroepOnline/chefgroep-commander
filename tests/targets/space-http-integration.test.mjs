import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import {
  SpaceCommandExecutor,
  SpaceEventStream,
  SpaceHttpClient,
} from '../../packages/targets/src/index.js';

test('SPACE real loopback HTTP management-to-SSE attach proves separate auth and process exit', async () => {
  const sessionId = 'proc_loopback01';
  const managementToken = 'mock-management-secret';
  const scopedToken = 'mock-session-scoped-secret';
  const expiry = new Date(Date.now() + 60_000).toISOString();
  const calls = [];
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    calls.push({
      method: request.method,
      url: request.url,
      auth: request.headers.authorization,
      key: request.headers['idempotency-key'],
      body: Buffer.concat(chunks).toString(),
    });
    if (request.method === 'GET' && request.url === '/v1/sandboxes/sbx_loopback01') {
      assert.equal(request.headers.authorization, 'Bearer ' + managementToken);
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ sandbox_id: 'sbx_loopback01', status: 'running',
        metadata: { commander_managed: 'disposable-v1', commander_owner: 'operator:test',
          commander_expires_at: expiry } }));
      return;
    }
    if (request.method === 'POST' && request.url === '/v1/sandboxes/sbx_loopback01/commands') {
      assert.equal(request.headers.authorization, 'Bearer ' + managementToken);
      assert.match(request.headers['idempotency-key'], /^[a-f0-9]{64}$/);
      assert.deepEqual(JSON.parse(Buffer.concat(chunks).toString()).command, ['printf', 'ready']);
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({
        session_id: sessionId,
        process_id: sessionId,
        attach: {
          events_url: '/v1/sessions/' + sessionId + '/events',
          token: scopedToken,
          expires_at: expiry,
        },
      }));
      return;
    }
    if (request.method === 'GET' && request.url === '/v1/sessions/' + sessionId + '/events') {
      assert.equal(request.headers.authorization, 'Bearer ' + scopedToken);
      response.setHeader('content-type', 'text/event-stream');
      response.write('data: {"type":"attached"}\n\n');
      response.write('data: {"type":"stdout","data_base64":"cmVhZHk="}\n\n');
      response.end('data: {"type":"process_exited","exit_code":0}\n\n');
      return;
    }
    response.statusCode = 404;
    response.end();
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const origin = 'http://127.0.0.1:' + server.address().port;
    const executor = new SpaceCommandExecutor({
      client: new SpaceHttpClient({ apiUrl: origin, token: managementToken }),
      stream: new SpaceEventStream({ dataPlaneUrl: origin }),
      authorize: async (grant) => grant.capability === 'sandbox.command' &&
        grant.target_id === 'ephemeral:space:sbx_loopback01',
    });
    const result = await executor.execute({
      provider: 'space',
      target_id: 'ephemeral:space:sbx_loopback01',
      provider_ref: { id: 'sbx_loopback01' },
      disposable: true,
      evidence: { owner_principal: 'operator:test', expires_at: expiry },
    }, {
      command: ['printf', 'ready'],
      request_id: 'req-run-01',
      owner_principal: 'operator:test',
    });
    assert.equal(result.stdout, 'ready');
    assert.equal(result.exit_code, 0);
    assert.equal(result.verified, true);
    assert.deepEqual(calls.map((call) => call.method), ['GET', 'POST', 'GET']);
    assert.notEqual(calls[0].auth, calls[2].auth);
    assert.equal(calls[2].key, undefined);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});
