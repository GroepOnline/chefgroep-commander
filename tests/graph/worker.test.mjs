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
  const adapterSource = fs.readFileSync(
    path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../packages/graph/src/policy-adapter.js'
    ),
    'utf8'
  );
  assert.equal(adapterSource.includes('fetch('), false);
  assert.equal(adapterSource.includes('https://'), false);
  assert.equal(adapterSource.includes('uxCommandBlocked'), false);
  assert.equal(adapterSource.includes('uxBlocked'), false);
  assert.equal(adapterSource.includes('blockedCommands'), false);
  assert.equal(adapterSource.includes('Policy.sandboxed'), false);
  assert.equal(adapterSource.includes('Policy.forMcp'), false);
  assert.equal(adapterSource.includes('Policy.trusted'), false);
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
      body: {
        operation: 'machine.run',
        device_id: 'dev-worker',
        policy_decision: {
          decision: 'allow',
          class: 'sandboxed',
          capabilities: ['process.exec:sandboxed'],
        },
      },
    })
  );
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.host, 'worker');
  assert.equal(body.status, 'handoff');
  assert.equal(body.device_id, 'dev-worker');
  assert.equal(body.resident_invoked, false);
  assert.equal(Object.hasOwn(body, 'command'), false);
  assert.equal(Object.hasOwn(body, 'policy_decision'), false);
  assert.equal(JSON.stringify(body).includes('process.exec'), false);
  assert.equal(body.steps.find((item) => item.id === 'policy').policy, 'allow');
});

test('loopback plan fails closed without an explicit allow', async () => {
  const missing = await graphFetch(
    request('http://127.0.0.1/graph/plan', {
      method: 'POST',
      body: { operation: 'machine.run', device_id: 'dev-worker' },
    })
  );
  assert.equal(missing.status, 400);
  assert.equal((await missing.json()).code, 'GRAPH_POLICY_REQUIRED');
  const denylist = await graphFetch(
    request('http://127.0.0.1/graph/plan', {
      method: 'POST',
      body: {
        operation: 'machine.task',
        device_id: 'dev-worker',
        policy_decision: { decision: 'allow', blockedCommands: ['true'] },
      },
    })
  );
  assert.equal(denylist.status, 400);
  const denied = await denylist.json();
  assert.equal(denied.code, 'GRAPH_POLICY_REQUIRED');
  assert.equal(JSON.stringify(denied).includes('blockedCommands'), false);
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
