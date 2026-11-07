import { Policy, PolicyDeniedError } from '../../policy/src/index.js';

export const GRAPH_POLICY_REQUIRED = 'GRAPH_POLICY_REQUIRED';
export const GRAPH_POLICY_DENIED = 'GRAPH_POLICY_DENIED';

const DECISION_FIELDS = new Set(['decision', 'class', 'capabilities']);
const REQUIRED_MESSAGE = 'effect handoff requires an explicit policy allow';
const DENIED_MESSAGE = 'policy decision does not admit this effect';

function failure(code, message) {
  return { ok: false, code, message };
}

function capabilityKind(raw) {
  const colon = raw.indexOf(':');
  return colon === -1 ? raw : raw.slice(0, colon);
}

function readDecisionCapabilities(decision) {
  if (decision.capabilities == null) return [];
  if (!Array.isArray(decision.capabilities)) return null;
  const capabilities = [];
  for (const raw of decision.capabilities) {
    if (typeof raw !== 'string') return null;
    const text = raw.trim();
    if (!text || text.length > 4096) return null;
    capabilities.push(text);
  }
  return capabilities;
}

/**
 * Pure check for one effect walk. A missing or non-allow decision fails closed.
 * The throwaway Policy parses only the caller's capability list. It does not
 * call a factory that installs default grants, and it never reads a command
 * string.
 */
export function inspectPolicyDecision(decision, { requireAllow }) {
  if (decision == null) {
    if (!requireAllow) return { ok: true, capability_count: null };
    return failure(GRAPH_POLICY_REQUIRED, REQUIRED_MESSAGE);
  }
  if (typeof decision !== 'object' || Array.isArray(decision)) {
    return failure(GRAPH_POLICY_REQUIRED, REQUIRED_MESSAGE);
  }
  for (const key of Object.keys(decision)) {
    if (!DECISION_FIELDS.has(key)) return failure(GRAPH_POLICY_REQUIRED, REQUIRED_MESSAGE);
  }
  const capabilities = readDecisionCapabilities(decision);
  if (!capabilities) return failure(GRAPH_POLICY_REQUIRED, REQUIRED_MESSAGE);
  if (capabilities.some((raw) => capabilityKind(raw) === 'secrets.use')) {
    return failure(GRAPH_POLICY_DENIED, DENIED_MESSAGE);
  }
  if (requireAllow && decision.decision !== 'allow') {
    return failure(GRAPH_POLICY_REQUIRED, REQUIRED_MESSAGE);
  }
  if (decision.decision != null && decision.decision !== 'allow' && decision.decision !== 'deny') {
    return failure(GRAPH_POLICY_REQUIRED, REQUIRED_MESSAGE);
  }
  let policy;
  try {
    policy = new Policy({
      class: decision.class ?? 'sandboxed',
      principal: { id: 'graph-handoff', kind: 'graph' },
      capabilities,
    });
  } catch (err) {
    if (err instanceof PolicyDeniedError) return failure(GRAPH_POLICY_DENIED, DENIED_MESSAGE);
    throw err;
  }
  const declared = new Set(capabilities);
  if (policy.capabilities.some((raw) => !declared.has(raw))) {
    return failure(GRAPH_POLICY_DENIED, DENIED_MESSAGE);
  }
  return { ok: true, capability_count: policy.capabilities.length };
}

/**
 * Copy an existing host Policy into an explicit allow. This does not add
 * capabilities the host does not already hold, and it does not read the
 * host's command denylist or secret broker.
 */
export function hostHandoffDecision(policy) {
  if (!policy || (policy.class !== 'sandboxed' && policy.class !== 'trusted')) return null;
  if (!Array.isArray(policy.capabilities)) return null;
  const capabilities = [];
  for (const raw of policy.capabilities) {
    if (typeof raw !== 'string') continue;
    const text = raw.trim();
    if (!text || text.length > 4096) continue;
    if (capabilityKind(text) === 'secrets.use') continue;
    capabilities.push(text);
  }
  return {
    decision: 'allow',
    class: policy.class,
    capabilities,
  };
}
