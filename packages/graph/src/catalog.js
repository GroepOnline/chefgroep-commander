export const GRAPH_SCHEMA = 'chefgroep.serverless-graph/v1';

export const GRAPH_HOSTS = Object.freeze(['gateway', 'worker']);

export const EFFECT_OPERATIONS = Object.freeze([
  'machine.run',
  'machine.job',
  'machine.lease',
  'machine.workspace',
  'machine.service',
  'machine.task',
  'machine.screenshot',
]);

export const CONTROL_OPERATIONS = Object.freeze([
  'graph.describe',
  'graph.plan',
  'machine.devices',
]);

// Node ids from docs/graph/agent-graph.json that may be visited. They are
// serverless control steps: no resident process, no device effect, no network.
// Every other id in that document stays non-authoritative and non-executable.
export const SOURCE_CONTROL_STEP_IDS = Object.freeze([
  'module:packages/graph',
  'module:packages/policy',
  'module:packages/protocol',
  'module:packages/audit',
]);

const SOURCE_CONTROL_STEPS = new Set(SOURCE_CONTROL_STEP_IDS);

export function sourceControlStep(id) {
  if (!SOURCE_CONTROL_STEPS.has(id)) return null;
  return Object.freeze({
    id,
    residency: 'serverless',
    invocation_cost: 1,
    standing_cost: 0,
    effect: 'none',
    executable: true,
    authority: false,
  });
}

const serverless = (id) =>
  Object.freeze({
    id,
    residency: 'serverless',
    invocation_cost: 1,
    standing_cost: 0,
    effect: 'none',
  });

export const GRAPH_NODES = Object.freeze([
  serverless('ingress'),
  serverless('identity'),
  serverless('policy'),
  serverless('address'),
  serverless('route'),
  serverless('audit'),
  Object.freeze({
    id: 'commanderd',
    residency: 'resident',
    invocation_cost: 0,
    standing_cost: 1,
    effect: 'device',
  }),
]);

export const GRAPH_EDGES = Object.freeze([
  Object.freeze({ from: 'ingress', to: 'identity', kind: 'spine' }),
  Object.freeze({ from: 'identity', to: 'policy', kind: 'spine' }),
  Object.freeze({ from: 'policy', to: 'address', kind: 'effect' }),
  Object.freeze({ from: 'address', to: 'route', kind: 'effect' }),
  Object.freeze({ from: 'route', to: 'audit', kind: 'effect' }),
  Object.freeze({ from: 'policy', to: 'audit', kind: 'control' }),
  Object.freeze({ from: 'audit', to: 'commanderd', kind: 'handoff' }),
]);

// Idle invocation cost is what non-serverless nodes bill with no walk in flight.
// Serverless invocation_cost is per walk, so it stays out of the idle total.
export function evaluateSpine(nodes) {
  const list = Array.isArray(nodes) ? nodes : [];
  let serverless = 0;
  let resident = 0;
  let idle = 0;
  let standing = 0;
  for (const node of list) {
    if (node?.residency === 'serverless') {
      serverless += 1;
    } else {
      resident += 1;
      const invocation = node?.invocation_cost;
      idle += typeof invocation === 'number' && Number.isFinite(invocation) ? invocation : 0;
    }
    const standingCost = node?.standing_cost;
    standing +=
      typeof standingCost === 'number' && Number.isFinite(standingCost) ? standingCost : 0;
  }
  return Object.freeze({
    serverless_nodes: serverless,
    resident_nodes: resident,
    majority_serverless: list.length > 0 && resident * 2 < list.length && serverless > resident,
    idle_invocation_cost: idle,
    standing_cost_units: standing,
  });
}

export const GRAPH_COST = evaluateSpine(GRAPH_NODES);
