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
  assert.equal(body.invocation_cost, 6);
  assert.equal(body.standing_cost, 1);
  assert.equal(body.idle_invocation_cost, 0);
  assert.equal(body.invocation_budget, null);
  assert.equal(Object.hasOwn(body, 'command'), false);
});

test('a worker plan budget of 1 does not hand off', async () => {
  const denied = await graphFetch(
    request('http://127.0.0.1/graph/plan', {
      method: 'POST',
      body: { operation: 'machine.run', device_id: 'dev-worker', invocation_budget: 1 },
    })
  );
  assert.equal(denied.status, 400);
  const body = await denied.json();
  assert.equal(body.code, 'GRAPH_BUDGET_EXCEEDED');
  assert.equal(body.status, undefined);
  const priced = await graphFetch(
    request('http://127.0.0.1/graph/plan', {
      method: 'POST',
      body: { operation: 'machine.run', device_id: 'dev-worker', invocation_budget: 6 },
    })
  );
  assert.equal(priced.status, 200);
  const plan = await priced.json();
  assert.equal(plan.status, 'handoff');
  assert.equal(plan.invocation_cost, 6);
  assert.equal(plan.standing_cost, 1);
  assert.equal(plan.invocation_budget, 6);
  assert.equal(plan.resident_invoked, false);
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
