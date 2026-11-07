import { AddressError, assertSegment, isPidOnlyRoute } from '../../protocol/src/address.js';
import {
  CONTROL_OPERATIONS,
  EFFECT_OPERATIONS,
  GRAPH_COST,
  GRAPH_EDGES,
  GRAPH_HOSTS,
  GRAPH_NODES,
  GRAPH_SCHEMA,
  evaluateSpine,
} from './catalog.js';

const EFFECT = new Set(EFFECT_OPERATIONS);
const CONTROL = new Set(CONTROL_OPERATIONS);
const ALLOWED_FIELDS = new Set([
  'operation',
  'device_id',
  'session_id',
  'job_id',
  'pid',
  'principal_id',
  'capabilities',
]);
const CAPABILITY_RE = /^[a-z][a-z0-9._:-]{0,63}$/;

export class GraphDenied extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'GraphDenied';
    this.code = code;
  }
}

function textField(value) {
  return typeof value === 'string' ? value.trim() : '';
}

const COMMAND_KEY_NAMES = new Set([
  'command',
  'cmd',
  'argv',
  'args',
  'stdin',
  'env',
  'shell',
  'script',
  'cmdline',
  'commandtext',
]);

function isCommandKey(key) {
  if (typeof key !== 'string') return false;
  const name = key.trim().toLowerCase().replace(/-/g, '_').replace(/_/g, '');
  return COMMAND_KEY_NAMES.has(name);
}

function rejectNestedCommand(value, seen) {
  if (!value || typeof value !== 'object') return;
  if (seen.has(value)) {
    throw new GraphDenied(
      'graph input field is not part of the control graph',
      'GRAPH_INPUT_REJECTED'
    );
  }
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) rejectNestedCommand(item, seen);
    return;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    throw new GraphDenied(
      'graph input field is not part of the control graph',
      'GRAPH_INPUT_REJECTED'
    );
  }
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== 'string' || isCommandKey(key)) {
      throw new GraphDenied(
        'graph input field is not part of the control graph',
        'GRAPH_INPUT_REJECTED'
      );
    }
    rejectNestedCommand(value[key], seen);
  }
}

function rejectShape(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new GraphDenied('graph input must be an object', 'GRAPH_INPUT_REJECTED');
  }
  const proto = Object.getPrototypeOf(input);
  if (proto !== Object.prototype && proto !== null) {
    throw new GraphDenied(
      'graph input field is not part of the control graph',
      'GRAPH_INPUT_REJECTED'
    );
  }
  for (const key of Reflect.ownKeys(input)) {
    if (typeof key !== 'string' || isCommandKey(key) || !ALLOWED_FIELDS.has(key)) {
      throw new GraphDenied(
        'graph input field is not part of the control graph',
        'GRAPH_INPUT_REJECTED'
      );
    }
    rejectNestedCommand(input[key], new Set([input]));
  }
}

function operationClass(operation) {
  if (typeof operation !== 'string' || !operation) return 'unknown';
  if (EFFECT.has(operation)) return 'effect';
  if (CONTROL.has(operation)) return 'control';
  return 'unknown';
}

function readPrincipal(input) {
  if (input.principal_id == null || input.principal_id === '') return null;
  const principal = textField(input.principal_id);
  if (!principal || principal.length > 128 || /[\s/]/.test(principal)) {
    throw new GraphDenied('principal_id is not a graph identity', 'GRAPH_INPUT_REJECTED');
  }
  return principal;
}

function readCapabilities(input) {
  if (input.capabilities == null) return null;
  if (!Array.isArray(input.capabilities) || input.capabilities.length > 16) {
    throw new GraphDenied('capabilities are not a graph grant', 'GRAPH_INPUT_REJECTED');
  }
  for (const capability of input.capabilities) {
    if (typeof capability !== 'string' || !CAPABILITY_RE.test(capability)) {
      throw new GraphDenied('capabilities are not a graph grant', 'GRAPH_INPUT_REJECTED');
    }
  }
  return input.capabilities.length;
}

function optionalSegment(name, value) {
  if (value == null || value === '') return null;
  if (typeof value !== 'string') return null;
  try {
    return assertSegment(name, value);
  } catch (err) {
    if (err instanceof AddressError) throw new GraphDenied(err.message, 'INVALID_ADDRESS');
    throw err;
  }
}

function requireEffectDevice(input) {
  const raw = Object.hasOwn(input, 'device_id') ? input.device_id : undefined;
  const pid = Object.hasOwn(input, 'pid') ? input.pid : undefined;
  const pidOnly = isPidOnlyRoute(pid);
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new GraphDenied(
      pidOnly
        ? 'PID_ONLY_ROUTING_FORBIDDEN: pid is a local attribute; device_id is required'
        : 'device_id is required',
      pidOnly ? 'PID_ONLY_ROUTING_FORBIDDEN' : 'MISSING_DEVICE_ID'
    );
  }
  if (raw !== raw.trim()) {
    throw new GraphDenied('graph route changed the requested device_id', 'GRAPH_REROUTE_FORBIDDEN');
  }
  try {
    const deviceId = assertSegment('device_id', raw);
    if (deviceId !== raw) {
      throw new GraphDenied(
        'graph route changed the requested device_id',
        'GRAPH_REROUTE_FORBIDDEN'
      );
    }
    return deviceId;
  } catch (err) {
    if (err instanceof GraphDenied) throw err;
    if (err instanceof AddressError) throw new GraphDenied(err.message, 'INVALID_ADDRESS');
    throw err;
  }
}

export function assertDeviceUnchanged(plan, requested) {
  if (typeof requested !== 'string' || plan?.device_id !== requested) {
    throw new GraphDenied('graph route changed the requested device_id', 'GRAPH_REROUTE_FORBIDDEN');
  }
  const steps = Array.isArray(plan.steps) ? plan.steps : [];
  for (const item of steps) {
    if (!item || typeof item !== 'object') continue;
    if (Object.hasOwn(item, 'device_id') && item.device_id !== requested) {
      throw new GraphDenied(
        'graph route changed the requested device_id',
        'GRAPH_REROUTE_FORBIDDEN'
      );
    }
    if (item.rerouted === true) {
      throw new GraphDenied(
        'graph route changed the requested device_id',
        'GRAPH_REROUTE_FORBIDDEN'
      );
    }
  }
  return plan;
}

export function assertAcceptedSpine(nodes) {
  const spine = evaluateSpine(nodes);
  const total = Array.isArray(nodes) ? nodes.length : 0;
  if (!(spine.resident_nodes * 2 < total) || !(spine.serverless_nodes > spine.resident_nodes)) {
    throw new GraphDenied('resident nodes must be the minority', 'GRAPH_SPINE_REJECTED');
  }
  if (spine.idle_invocation_cost !== 0) {
    throw new GraphDenied('idle invocation cost must be 0', 'GRAPH_SPINE_REJECTED');
  }
  return spine;
}

function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonical(item)).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
}

async function sha256hex(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function step(id, extra = {}) {
  const node = GRAPH_NODES.find((item) => item.id === id);
  return {
    id,
    residency: node.residency,
    invocation_cost: node.invocation_cost,
    invoked: node.residency === 'serverless',
    ...extra,
  };
}

export function createGraphRuntime(options = {}) {
  if (options == null || typeof options !== 'object' || Array.isArray(options)) {
    throw new GraphDenied('graph host must be gateway or worker', 'GRAPH_HOST_REJECTED');
  }
  for (const key of Reflect.ownKeys(options)) {
    if (key === 'residentHandler' || typeof options[key] === 'function') {
      throw new GraphDenied('the graph never invokes the resident leaf', 'GRAPH_RESIDENT_REJECTED');
    }
    if (key !== 'host') {
      throw new GraphDenied('graph host must be gateway or worker', 'GRAPH_HOST_REJECTED');
    }
  }
  const host = options.host ?? 'gateway';
  if (!GRAPH_HOSTS.includes(host)) {
    throw new GraphDenied('graph host must be gateway or worker', 'GRAPH_HOST_REJECTED');
  }
  assertAcceptedSpine(GRAPH_NODES);
  const role = host === 'worker' ? 'serverless' : 'combo';

  function describe() {
    const spine = assertAcceptedSpine(GRAPH_NODES);
    return {
      schema: GRAPH_SCHEMA,
      host,
      role,
      authority: 'runtime-graph',
      source_graph_authority: false,
      ...spine,
      nodes: structuredClone(GRAPH_NODES),
      edges: structuredClone(GRAPH_EDGES),
      resident_leaf: 'commanderd',
    };
  }

  async function walk(input) {
    rejectShape(input);
    const operation = input.operation;
    const kind = operationClass(operation);
    if (kind === 'unknown') {
      throw new GraphDenied('unknown graph operation', 'GRAPH_UNKNOWN_OPERATION');
    }
    const principalId = readPrincipal(input);
    const capabilityCount = readCapabilities(input);
    const steps = [
      step('ingress', { operation }),
      step('identity', { principal_id: principalId, authority: 'host' }),
      step('policy', {
        policy: capabilityCount == null ? 'deferred-to-host' : 'declared',
        capability_count: capabilityCount,
      }),
    ];
    let deviceId = null;
    let sessionId = null;
    let jobId = null;
    if (kind === 'effect') {
      deviceId = requireEffectDevice(input);
      sessionId = optionalSegment('session_id', input.session_id);
      jobId = optionalSegment('job_id', input.job_id);
      steps.push(
        step('address', { device_id: deviceId }),
        step('route', { device_id: deviceId, leaf: 'commanderd', rerouted: false })
      );
    }
    const decision = kind === 'effect' ? 'handoff' : 'settled';
    const leaf = kind === 'effect' ? 'commanderd' : null;
    const audit = {
      schema: GRAPH_SCHEMA,
      operation,
      device_id: deviceId,
      principal_id: principalId,
      decision,
      leaf,
    };
    steps.push(step('audit', { audit_sha256: await sha256hex(canonical(audit)) }));
    if (kind === 'effect') steps.push(step('commanderd', { device_id: deviceId }));
    const invocationCost = steps.reduce((sum, item) => sum + item.invocation_cost, 0);
    const residentInvoked = steps.some((item) => item.residency === 'resident' && item.invoked);
    const plan = {
      schema: GRAPH_SCHEMA,
      host,
      role,
      operation,
      status: decision,
      leaf,
      device_id: deviceId,
      session_id: sessionId,
      job_id: jobId,
      resident_invoked: residentInvoked,
      idle_invocation_cost: GRAPH_COST.idle_invocation_cost,
      invocation_cost: invocationCost,
      steps,
      audit_sha256: steps.find((item) => item.id === 'audit').audit_sha256,
    };
    if (kind === 'effect') assertDeviceUnchanged(plan, input.device_id);
    return plan;
  }

  async function assertEffectHandoff(input) {
    const plan = await walk(input);
    if (
      plan.status !== 'handoff' ||
      plan.leaf !== 'commanderd' ||
      plan.resident_invoked !== false
    ) {
      throw new GraphDenied('effect requires a commanderd handoff', 'GRAPH_HANDOFF_REQUIRED');
    }
    return assertDeviceUnchanged(plan, input.device_id);
  }

  return { host, role, describe, walk, assertEffectHandoff };
}
