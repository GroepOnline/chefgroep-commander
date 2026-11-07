import fs from 'node:fs';
import path from 'node:path';
import { AddressError, assertSegment, isPidOnlyRoute } from '../../protocol/src/address.js';
import {
  CONTROL_OPERATIONS,
  EFFECT_OPERATIONS,
  GRAPH_COST,
  GRAPH_EDGES,
  GRAPH_HOSTS,
  GRAPH_NODES,
  GRAPH_SCHEMA,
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
export const PLAN_RECEIPT_FILE = 'plan-receipts.jsonl';
const RECEIPT_KEYS = Object.freeze(['operation', 'device_id', 'decision', 'audit_sha256']);

export function planReceiptLine(record) {
  const line = {};
  for (const key of RECEIPT_KEYS) line[key] = record[key] ?? null;
  return `${JSON.stringify(line)}\n`;
}

export function appendPlanReceipt(dir, record) {
  const line = planReceiptLine(record);
  fs.appendFileSync(path.join(dir, PLAN_RECEIPT_FILE), line, { encoding: 'utf8', flag: 'a' });
  return line;
}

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

function rejectShape(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new GraphDenied('graph input must be an object', 'GRAPH_INPUT_REJECTED');
  }
  for (const key of Object.keys(input)) {
    if (!ALLOWED_FIELDS.has(key)) {
      throw new GraphDenied(
        'graph input field is not part of the control graph',
        'GRAPH_INPUT_REJECTED'
      );
    }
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
  if (value == null) return null;
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text) return null;
  try {
    return assertSegment(name, text);
  } catch (err) {
    if (err instanceof AddressError) throw new GraphDenied(err.message, 'INVALID_ADDRESS');
    throw err;
  }
}

function requireEffectDevice(input) {
  const deviceId = textField(input.device_id);
  const pid = input.pid;
  if (!deviceId) {
    throw new GraphDenied(
      pid || isPidOnlyRoute(pid)
        ? 'PID_ONLY_ROUTING_FORBIDDEN: pid is a local attribute; device_id is required'
        : 'device_id is required',
      pid ? 'PID_ONLY_ROUTING_FORBIDDEN' : 'MISSING_DEVICE_ID'
    );
  }
  try {
    return assertSegment('device_id', deviceId);
  } catch (err) {
    if (err instanceof AddressError) throw new GraphDenied(err.message, 'INVALID_ADDRESS');
    throw err;
  }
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

function receiptDirectory(options) {
  if (
    !Object.hasOwn(options, 'receiptDir') ||
    options.receiptDir == null ||
    options.receiptDir === ''
  ) {
    return null;
  }
  if (typeof options.receiptDir !== 'string') {
    throw new GraphDenied('plan receipt directory must be a local path', 'GRAPH_RECEIPT_REJECTED');
  }
  const dir = options.receiptDir.trim();
  if (!dir || dir.includes('\0')) {
    throw new GraphDenied('plan receipt directory must be a local path', 'GRAPH_RECEIPT_REJECTED');
  }
  return dir;
}

export function createGraphRuntime(options = {}) {
  const host = options.host ?? 'gateway';
  if (!GRAPH_HOSTS.includes(host)) {
    throw new GraphDenied('graph host must be gateway or worker', 'GRAPH_HOST_REJECTED');
  }
  if (options.residentHandler != null) {
    throw new GraphDenied('the graph never invokes the resident leaf', 'GRAPH_RESIDENT_REJECTED');
  }
  const receiptDir = receiptDirectory(options);
  const role = host === 'worker' ? 'serverless' : 'combo';

  function describe() {
    return {
      schema: GRAPH_SCHEMA,
      host,
      role,
      authority: 'runtime-graph',
      source_graph_authority: false,
      ...GRAPH_COST,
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
    const auditSha = steps.find((item) => item.id === 'audit').audit_sha256;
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
      resident_invoked: false,
      idle_invocation_cost: 0,
      invocation_cost: invocationCost,
      steps,
      audit_sha256: auditSha,
    };
    if (receiptDir) {
      appendPlanReceipt(receiptDir, {
        operation: plan.operation,
        device_id: plan.device_id,
        decision: plan.status,
        audit_sha256: plan.audit_sha256,
      });
    }
    return plan;
  }

  async function assertEffectHandoff(input) {
    const plan = await walk(input);
    const requested = textField(input.device_id);
    if (
      plan.status !== 'handoff' ||
      plan.leaf !== 'commanderd' ||
      plan.resident_invoked !== false
    ) {
      throw new GraphDenied('effect requires a commanderd handoff', 'GRAPH_HANDOFF_REQUIRED');
    }
    if (!plan.device_id || plan.device_id !== requested) {
      throw new GraphDenied(
        'graph route changed the requested device_id',
        'GRAPH_REROUTE_FORBIDDEN'
      );
    }
    return plan;
  }

  return { host, role, describe, walk, assertEffectHandoff };
}
