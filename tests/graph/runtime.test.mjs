import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { GRAPH_COST } from '../../packages/graph/src/catalog.js';
import {
  hostHandoffDecision,
  inspectPolicyDecision,
} from '../../packages/graph/src/policy-adapter.js';
import { projectSourceGraph } from '../../packages/graph/src/project.js';
import { GraphDenied, createGraphRuntime } from '../../packages/graph/src/runtime.js';
import { Policy } from '../../packages/policy/src/index.js';

const ALLOW = Object.freeze({
  decision: 'allow',
  class: 'sandboxed',
  capabilities: ['process.exec:sandboxed', 'network.egress:none'],
});

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('the catalog is mostly serverless and idle walks cost nothing', () => {
  assert.equal(GRAPH_COST.majority_serverless, true);
  assert.equal(GRAPH_COST.serverless_nodes, 6);
  assert.equal(GRAPH_COST.resident_nodes, 1);
  assert.equal(GRAPH_COST.idle_invocation_cost, 0);
  assert.equal(GRAPH_COST.standing_cost_units, 1);
  const gateway = createGraphRuntime({ host: 'gateway' });
  const worker = createGraphRuntime({ host: 'worker' });
  assert.equal(gateway.describe().role, 'combo');
  assert.equal(worker.describe().role, 'serverless');
  assert.equal(gateway.describe().source_graph_authority, false);
  assert.equal(worker.describe().idle_invocation_cost, 0);
});

test('the runtime refuses to own the resident leaf', () => {
  assert.throws(
    () => createGraphRuntime({ host: 'worker', residentHandler() {} }),
    (err) => err instanceof GraphDenied && err.code === 'GRAPH_RESIDENT_REJECTED'
  );
  assert.throws(
    () => createGraphRuntime({ host: 'gateway', residentHandler() {} }),
    (err) => err instanceof GraphDenied && err.code === 'GRAPH_RESIDENT_REJECTED'
  );
  assert.throws(
    () => createGraphRuntime({ host: 'edge' }),
    (err) => err instanceof GraphDenied && err.code === 'GRAPH_HOST_REJECTED'
  );
});

test('an effect walk hands off to the requested device and does not invoke it', async () => {
  const runtime = createGraphRuntime({ host: 'gateway' });
  const plan = await runtime.assertEffectHandoff({
    operation: 'machine.run',
    device_id: 'dev-native-gw',
    session_id: 'native-chat',
    pid: 42,
    policy_decision: ALLOW,
  });
  assert.equal(plan.status, 'handoff');
  assert.equal(plan.leaf, 'commanderd');
  assert.equal(plan.device_id, 'dev-native-gw');
  assert.equal(plan.session_id, 'native-chat');
  assert.equal(plan.resident_invoked, false);
  assert.equal(plan.idle_invocation_cost, 0);
  assert.equal(plan.invocation_cost, 6);
  assert.equal(plan.steps.at(-1).invoked, false);
  assert.equal(plan.steps.at(-1).residency, 'resident');
  assert.equal(plan.steps.find((item) => item.id === 'policy').policy, 'allow');
  assert.equal(plan.steps.find((item) => item.id === 'policy').capability_count, 2);
  assert.equal(
    plan.steps.filter((item) => item.residency === 'serverless').every((item) => item.invoked),
    true
  );
  const other = await runtime.walk({
    operation: 'machine.task',
    device_id: 'dev-other',
    policy_decision: ALLOW,
  });
  assert.equal(other.device_id, 'dev-other');
  assert.notEqual(other.audit_sha256, plan.audit_sha256);
});

test('missing and PID-only routes fail with the gateway address codes', async () => {
  const runtime = createGraphRuntime({ host: 'worker' });
  await assert.rejects(
    () => runtime.walk({ operation: 'machine.run' }),
    (err) => err.code === 'MISSING_DEVICE_ID' && err.message === 'device_id is required'
  );
  await assert.rejects(
    () => runtime.walk({ operation: 'machine.run', pid: 9 }),
    (err) =>
      err.code === 'PID_ONLY_ROUTING_FORBIDDEN' && /PID_ONLY_ROUTING_FORBIDDEN/.test(err.message)
  );
  await assert.rejects(
    () => runtime.walk({ operation: 'machine.run', device_id: '1234' }),
    (err) => err.code === 'INVALID_ADDRESS'
  );
});

test('control walks settle on the serverless spine', async () => {
  const plan = await createGraphRuntime().walk({ operation: 'machine.devices' });
  assert.equal(plan.status, 'settled');
  assert.equal(plan.leaf, null);
  assert.equal(plan.device_id, null);
  assert.equal(plan.invocation_cost, 4);
  assert.equal(plan.steps.find((item) => item.id === 'policy').policy, 'not-required');
  assert.equal(
    plan.steps.some((item) => item.id === 'commanderd'),
    false
  );
  const described = createGraphRuntime().describe();
  assert.equal(described.resident_leaf, 'commanderd');
  const deniedControl = await createGraphRuntime().walk({
    operation: 'graph.describe',
    policy_decision: { decision: 'deny' },
  });
  assert.equal(deniedControl.status, 'settled');
});

test('command text and alternate routes never enter the walk', async () => {
  const runtime = createGraphRuntime({ host: 'worker' });
  for (const field of ['command', 'env', 'stdin', 'fallback_device_id', 'secret']) {
    await assert.rejects(
      () => runtime.walk({ operation: 'machine.run', device_id: 'dev-a', [field]: 'true' }),
      (err) => err.code === 'GRAPH_INPUT_REJECTED'
    );
  }
});

test('an effect without an explicit allow fails closed', async () => {
  const runtime = createGraphRuntime({ host: 'worker' });
  await assert.rejects(
    () => runtime.assertEffectHandoff({ operation: 'machine.run', device_id: 'dev-a' }),
    (err) =>
      err instanceof GraphDenied &&
      err.code === 'GRAPH_POLICY_REQUIRED' &&
      err.message === 'effect handoff requires an explicit policy allow'
  );
  await assert.rejects(
    () =>
      runtime.walk({
        operation: 'machine.screenshot',
        device_id: 'dev-a',
        capabilities: ['process.exec:sandboxed'],
      }),
    (err) => err.code === 'GRAPH_POLICY_REQUIRED'
  );
  await assert.rejects(
    () =>
      runtime.walk({
        operation: 'machine.run',
        device_id: 'dev-a',
        policy_decision: { decision: 'deny', capabilities: ['process.exec:sandboxed'] },
      }),
    (err) => err.code === 'GRAPH_POLICY_REQUIRED'
  );
  await assert.rejects(
    () =>
      runtime.walk({
        operation: 'machine.run',
        device_id: 'dev-a',
        policy_decision: { decision: 'allow', blockedCommands: ['rm'], command: 'rm -rf /' },
      }),
    (err) => err.code === 'GRAPH_POLICY_REQUIRED' && !/blockedCommands|rm -rf/.test(err.message)
  );
});

test('an explicit allow does not install a default grant or echo secrets', async () => {
  const runtime = createGraphRuntime({ host: 'gateway' });
  const sandboxed = Policy.sandboxed({ allowedDirectories: [] });
  assert.equal(sandboxed.has('process.exec', 'sandboxed'), true);
  const empty = await runtime.walk({
    operation: 'machine.run',
    device_id: 'dev-empty',
    policy_decision: { decision: 'allow' },
  });
  assert.equal(empty.status, 'handoff');
  assert.equal(empty.steps.find((item) => item.id === 'policy').capability_count, 0);
  assert.equal(JSON.stringify(empty).includes('process.exec'), false);

  await assert.rejects(
    () =>
      runtime.walk({
        operation: 'machine.service',
        device_id: 'dev-secret',
        policy_decision: {
          decision: 'allow',
          class: 'trusted',
          capabilities: ['secrets.use:github-prod'],
        },
      }),
    (err) => err.code === 'GRAPH_POLICY_DENIED' && !err.message.includes('github-prod')
  );
  await assert.rejects(
    () =>
      runtime.walk({
        operation: 'machine.run',
        device_id: 'dev-class',
        policy_decision: { decision: 'allow', class: 'root' },
      }),
    (err) => err.code === 'GRAPH_POLICY_DENIED'
  );

  const host = new Policy({
    class: 'trusted',
    principal: { id: 'host', kind: 'service' },
    capabilities: ['process.exec:trusted', 'secrets.use:github-prod', 'network.egress:restricted'],
    blockedCommands: ['rm'],
  });
  const decision = hostHandoffDecision(host);
  assert.equal(decision.decision, 'allow');
  assert.equal(decision.capabilities.includes('process.exec:trusted'), true);
  assert.equal(decision.capabilities.includes('secrets.use:github-prod'), false);
  assert.equal(Object.hasOwn(decision, 'blockedCommands'), false);
  assert.equal(hostHandoffDecision(null), null);
  const plan = await runtime.assertEffectHandoff({
    operation: 'machine.run',
    device_id: 'dev-host',
    policy_decision: decision,
  });
  const encoded = JSON.stringify(plan);
  assert.equal(encoded.includes('github-prod'), false);
  assert.equal(encoded.includes('secrets.use'), false);
  assert.equal(encoded.includes('blockedCommands'), false);
  assert.equal(Object.hasOwn(plan, 'policy_decision'), false);
  const missing = inspectPolicyDecision(undefined, { requireAllow: true });
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'GRAPH_POLICY_REQUIRED');
});

test('the source agent graph is projected as non-executable evidence', () => {
  const document = JSON.parse(
    fs.readFileSync(path.join(root, 'docs/graph/agent-graph.json'), 'utf8')
  );
  const projected = projectSourceGraph(document);
  assert.equal(projected.authority, false);
  assert.equal(projected.executable, false);
  assert.equal(projected.node_count, document.nodes.length);
  assert.throws(
    () => projectSourceGraph({ schema: 'chefgroep.serverless-graph/v1', nodes: [] }),
    (err) => err.code === 'GRAPH_SOURCE_REJECTED'
  );
});
