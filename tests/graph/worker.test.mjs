import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { graphFetch } from '../../packages/graph/src/worker.mjs';

const workerSource = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), '../../packages/graph/src/worker.mjs'),
  'utf8'
);

function request(url, { method = 'GET', body } = {}) {
  return new Request(url, {
    method,
    headers: body == null ? undefined : { 'Content-Type': 'application/json' },
    body: body == null ? undefined : JSON.stringify(body),
  });
}

test('the worker entry has no outbound fetch', () => {
  assert.equal(workerSource.includes('fetch('), false);
  assert.equal(workerSource.includes('https://'), false);
});

test('loopback describe is the serverless catalog', async () => {
  const response = await graphFetch(request('http://127.0.0.1/graph'));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.role, 'serverless');
  assert.equal(body.majority_serverless, true);
  assert.equal(body.idle_invocation_cost, 0);
  assert.equal(body.resident_leaf, 'commanderd');
  assert.equal(body.source_graph_authority, false);
});

test('loopback plan stops at the resident handoff', async () => {
  const response = await graphFetch(
    request('http://localhost/graph/plan', {
      method: 'POST',
      body: { operation: 'machine.run', device_id: 'dev-worker' },
    })
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.host, 'worker');
  assert.equal(body.status, 'handoff');
  assert.equal(body.device_id, 'dev-worker');
  assert.equal(body.resident_invoked, false);
  assert.equal(Object.hasOwn(body, 'command'), false);
});

test('the worker echoes device_id and rejects a trimmed rewrite', async () => {
  const exact = await graphFetch(
    request('http://127.0.0.1/graph/plan', {
      method: 'POST',
      body: { operation: 'machine.task', device_id: 'Dev-Exact' },
    })
  );
  assert.equal(exact.status, 200);
  const body = await exact.json();
  assert.equal(body.device_id, 'Dev-Exact');
  assert.equal(body.idle_invocation_cost, 0);
  assert.equal(body.resident_invoked, false);
  const resident = body.steps.filter((item) => item.residency === 'resident');
  assert.ok(resident.length * 2 < body.steps.length);
  const padded = await graphFetch(
    request('http://127.0.0.1/graph/plan', {
      method: 'POST',
      body: { operation: 'machine.task', device_id: ' dev-a' },
    })
  );
  assert.equal(padded.status, 400);
  assert.equal((await padded.json()).code, 'GRAPH_REROUTE_FORBIDDEN');
});

test('the worker visits an allowlisted source step and rejects the rest', async () => {
  const allowed = await graphFetch(
    request('http://127.0.0.1/graph/plan', {
      method: 'POST',
      body: { operation: 'module:packages/audit' },
    })
  );
  assert.equal(allowed.status, 200);
  const body = await allowed.json();
  assert.equal(body.status, 'settled');
  assert.equal(body.resident_invoked, false);
  assert.equal(body.source_graph_authority, false);
  assert.equal(
    body.steps.some((step) => step.id === 'module:packages/audit' && step.invoked),
    true
  );
  const unknown = await graphFetch(
    request('http://127.0.0.1/graph/plan', {
      method: 'POST',
      body: { operation: 'agent:Cursor' },
    })
  );
  assert.equal(unknown.status, 400);
  assert.equal((await unknown.json()).code, 'GRAPH_SOURCE_NODE_REJECTED');
  const resident = await graphFetch(
    request('http://localhost/graph/plan', {
      method: 'POST',
      body: {
        operation: 'machine.run',
        device_id: 'dev-worker',
        source_route: 'module:crates/commanderd',
      },
    })
  );
  assert.equal(resident.status, 400);
  assert.equal((await resident.json()).code, 'GRAPH_SOURCE_NODE_REJECTED');
});

test('the worker rejects public hosts, smuggled fields, and PID-only plans', async () => {
  const remote = await graphFetch(request('http://example.com/graph'));
  assert.equal(remote.status, 403);
  const smuggled = await graphFetch(
    request('http://127.0.0.1/graph/plan', {
      method: 'POST',
      body: { operation: 'machine.run', device_id: 'dev-a', command: 'true' },
    })
  );
  assert.equal(smuggled.status, 400);
  assert.equal((await smuggled.json()).code, 'GRAPH_INPUT_REJECTED');
  const pid = await graphFetch(
    request('http://[::1]/graph/plan', {
      method: 'POST',
      body: { operation: 'machine.screenshot', pid: 9 },
    })
  );
  assert.equal(pid.status, 400);
  assert.equal((await pid.json()).code, 'PID_ONLY_ROUTING_FORBIDDEN');
});

test('worker method failures advertise only the method accepted by the route', async () => {
  for (const [route, method, allowed] of [
    ['/graph', 'POST', 'GET'],
    ['/graph/plan', 'GET', 'POST'],
    ['/graph/plan', 'DELETE', 'POST'],
  ]) {
    const response = await graphFetch(request(`http://localhost${route}`, { method }));
    assert.equal(response.status, 405);
    assert.equal(response.headers.get('allow'), allowed);
  }
});

test('worker enforces the byte limit with absent or understated content-length', async () => {
  const body = JSON.stringify({ operation: 'graph.plan', principal_id: 'é'.repeat(9000) });
  assert.ok(body.length < 16 * 1024);
  for (const length of [undefined, '1']) {
    const response = await graphFetch(
      new Request('http://localhost/graph/plan', {
        method: 'POST',
        body,
        headers: length === undefined ? {} : { 'content-length': length },
      })
    );
    assert.equal(response.status, 413);
    assert.equal((await response.json()).code, 'GRAPH_INPUT_REJECTED');
  }
});

test('worker accepts exactly the byte limit and rejects an invalid declaration', async () => {
  const body = JSON.stringify({ operation: 'graph.plan' }).padEnd(16 * 1024, ' ');
  assert.equal(
    (
      await graphFetch(
        new Request('http://localhost/graph/plan', {
          method: 'POST',
          body,
        })
      )
    ).status,
    200
  );
  for (const length of ['-1', 'NaN', '1.5', '16385']) {
    const response = await graphFetch(
      new Request('http://localhost/graph/plan', {
        method: 'POST',
        body: '{}',
        headers: { 'content-length': length },
      })
    );
    assert.equal(response.status, length === '16385' ? 413 : 400);
  }
});

test('worker cancels an oversized stream before consuming its remaining body', async () => {
  let pulls = 0;
  let cancelled = false;
  const body = new ReadableStream(
    {
      pull(controller) {
        pulls += 1;
        controller.enqueue(new Uint8Array(8 * 1024));
        if (pulls === 10) controller.close();
      },
      cancel() {
        cancelled = true;
      },
    },
    { highWaterMark: 0 }
  );
  const response = await graphFetch(
    new Request('http://localhost/graph/plan', {
      method: 'POST',
      body,
      duplex: 'half',
    })
  );
  assert.equal(response.status, 413);
  assert.equal(pulls, 3);
  assert.equal(cancelled, true);
});

test('worker reads split UTF-8 and rejects malformed or failed body streams', async () => {
  const bytes = new TextEncoder().encode(
    JSON.stringify({ operation: 'graph.plan', principal_id: 'é' })
  );
  let offset = 0;
  const body = new ReadableStream({
    pull(controller) {
      if (offset === bytes.length) controller.close();
      else controller.enqueue(bytes.slice(offset, ++offset));
    },
  });
  assert.equal(
    (
      await graphFetch(
        new Request('http://localhost/graph/plan', {
          method: 'POST',
          body,
          duplex: 'half',
        })
      )
    ).status,
    200
  );
  for (const body of [
    new Uint8Array([0xff]),
    new ReadableStream({
      start(controller) {
        controller.error(new Error('test stream failed'));
      },
    }),
  ]) {
    const response = await graphFetch(
      new Request('http://localhost/graph/plan', {
        method: 'POST',
        body,
        duplex: 'half',
      })
    );
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, 'GRAPH_INPUT_REJECTED');
  }
});

test('deeply nested rejected input does not overflow the runtime stack', async () => {
  const body =
    '{"operation":"graph.plan","capabilities":' + '['.repeat(6000) + '0' + ']'.repeat(6000) + '}';
  const response = await graphFetch(
    new Request('http://localhost/graph/plan', { method: 'POST', body })
  );
  assert.equal(response.status, 400);
  assert.equal((await response.json()).code, 'GRAPH_INPUT_REJECTED');
});
