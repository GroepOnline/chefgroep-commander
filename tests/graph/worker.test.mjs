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
  const sources = ['worker.mjs', 'catalog.js', 'project.js', 'runtime.js', 'index.js'];
  for (const name of sources) {
    const text = fs.readFileSync(
      path.join(path.dirname(fileURLToPath(import.meta.url)), '../../packages/graph/src', name),
      'utf8'
    );
    assert.equal(text.includes('fetch('), false, name);
    assert.equal(text.includes('https://'), false, name);
    assert.equal(text.includes('0.0.0.0'), false, name);
    assert.equal(text.includes('createServer'), false, name);
  }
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

test('loopback plan can visit an allowlisted source step and nothing else', async () => {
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
  assert.equal(body.leaf, null);
  assert.equal(body.source_graph_authority, false);
  assert.equal(Object.hasOwn(body, 'command'), false);
  assert.equal(
    body.steps.some((step) => step.id === 'module:packages/audit' && step.invoked),
    true
  );
  assert.equal(
    body.steps.some((step) => step.id === 'commanderd'),
    false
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

  const remote = await graphFetch(
    request('http://example.com/graph/plan', {
      method: 'POST',
      body: { operation: 'module:packages/graph' },
    })
  );
  assert.equal(remote.status, 403);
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
