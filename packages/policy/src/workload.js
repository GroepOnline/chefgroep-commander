import { redact } from '../../audit/src/redact.js';
import {
  parseCapability,
  rejectTrustedOnlyForClass,
} from './capabilities.js';

/** Resolved workload kinds at the policy boundary. Not a boolean scatter. */
export const WORKLOAD_KINDS = Object.freeze(['interactive', 'background']);

const WORKLOAD_KIND_SET = new Set(WORKLOAD_KINDS);
const WORKLOAD_SOURCES = new Set(['explicit', 'omitted', 'fail_safe']);
const INTERACTIVE_ALIASES = new Set(['interactive', 'foreground']);
const BACKGROUND_ALIASES = new Set(['background', 'autonomous']);
const FEATURE_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/;
const JWT_LIKE_RE = /^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$/;

/**
 * Per-kind policy class and quota envelope.
 * Interactive may keep caller-configured unbounded budgets.
 * Background never inherits Infinity / null quotas by default.
 */
export const WORKLOAD_POLICY = Object.freeze({
  interactive: Object.freeze({
    maxClass: 'trusted',
    rateLimits: Object.freeze({
      execPerMinute: Infinity,
      writePerMinute: Infinity,
      screenPerMinute: Infinity,
    }),
    budgets: Object.freeze({
      wallTimeMs: null,
      stepCount: null,
      captureFiles: null,
      captureBytes: null,
    }),
  }),
  background: Object.freeze({
    maxClass: 'sandboxed',
    rateLimits: Object.freeze({
      execPerMinute: 12,
      writePerMinute: 24,
      screenPerMinute: 1,
    }),
    budgets: Object.freeze({
      wallTimeMs: 30_000,
      stepCount: 8,
      captureFiles: 0,
      captureBytes: 0,
    }),
  }),
});

function freezeWorkload({ kind, id, source }) {
  return Object.freeze({
    kind,
    id,
    source,
  });
}

export function sanitizeWorkloadId(value) {
  if (value == null || value === '') return null;
  const text = String(value).trim();
  if (!FEATURE_RE.test(text)) return null;
  if (redact(text) !== text || JWT_LIKE_RE.test(text)) return null;
  return text;
}

function failSafeBackground(id = null) {
  return freezeWorkload({ kind: 'background', id, source: 'fail_safe' });
}

function specFor(kind) {
  switch (kind) {
    case 'interactive':
      return WORKLOAD_POLICY.interactive;
    case 'background':
      return WORKLOAD_POLICY.background;
    default:
      return WORKLOAD_POLICY.background;
  }
}

function capClass(requested, maxClass) {
  if (requested === 'trusted' && maxClass !== 'trusted') return maxClass;
  return requested;
}

function finitePositiveNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null;
}

function boundRate(requested, cap) {
  if (requested == null || requested === Infinity || requested <= 0) return cap;
  const value = finitePositiveNumber(requested);
  if (value == null) return cap;
  if (cap === Infinity) return value;
  return Math.min(value, cap);
}

function boundBudget(requested, cap) {
  if (cap == null) return requested ?? null;
  if (requested == null || requested === Infinity) return cap;
  if (typeof requested !== 'number' || !Number.isFinite(requested) || requested < 0) return cap;
  return Math.min(requested, cap);
}

/**
 * Demote capabilities so they are legal for `targetClass`.
 * Trusted-only grants are rewritten or dropped rather than inherited.
 */
export function demoteCapabilities(capabilities, targetClass) {
  if (targetClass === 'trusted') {
    return [...(Array.isArray(capabilities) ? capabilities : [])];
  }
  const out = [];
  for (const raw of Array.isArray(capabilities) ? capabilities : []) {
    const parsed = parseCapability(raw);
    if (parsed.kind === 'process.exec' && parsed.qualifier === 'trusted') {
      out.push('process.exec:sandboxed');
      continue;
    }
    if (parsed.kind === 'network.egress' && parsed.qualifier && parsed.qualifier !== 'none') {
      out.push('network.egress:none');
      continue;
    }
    try {
      rejectTrustedOnlyForClass(parsed, targetClass);
      out.push(parsed.raw);
    } catch {
      // Drop trusted-only grants (secrets, services, screen, world-open fs).
    }
  }
  return out;
}

/**
 * Apply the per-kind class cap and quota envelope.
 * Background never keeps unbounded interactive rate limits or budgets.
 */
export function applyWorkloadPolicy(kind, requested = {}) {
  const resolvedKind = WORKLOAD_KIND_SET.has(kind) ? kind : 'background';
  const spec = specFor(resolvedKind);
  const requestedClass = requested.class ?? 'sandboxed';
  const policyClass = capClass(requestedClass, spec.maxClass);
  const rateLimits = requested.rateLimits ?? {};
  const budgets = requested.budgets ?? {};
  const capabilities =
    policyClass === requestedClass
      ? [...(requested.capabilities || [])]
      : demoteCapabilities(requested.capabilities, policyClass);
  return {
    kind: resolvedKind,
    class: policyClass,
    capabilities,
    rateLimits: {
      execPerMinute: boundRate(rateLimits.execPerMinute, spec.rateLimits.execPerMinute),
      writePerMinute: boundRate(rateLimits.writePerMinute, spec.rateLimits.writePerMinute),
      screenPerMinute: boundRate(rateLimits.screenPerMinute, spec.rateLimits.screenPerMinute),
    },
    budgets: {
      wallTimeMs: boundBudget(budgets.wallTimeMs, spec.budgets.wallTimeMs),
      stepCount: boundBudget(budgets.stepCount, spec.budgets.stepCount),
      captureFiles: boundBudget(budgets.captureFiles, spec.budgets.captureFiles),
      captureBytes: boundBudget(budgets.captureBytes, spec.budgets.captureBytes),
    },
  };
}

/**
 * Parse a workload identity.
 *
 * Omitted `workload` (legacy callers / existing tests) defaults to `interactive`
 * so current interactive budgets keep working. CHE-191 fail-safe applies when
 * the caller *claims* it cannot distinguish kinds: `requireWorkload: true`,
 * `kind: 'unknown'`, missing kind on a provided object, or `distinguished: false`.
 * Those resolve to `background` with the stricter envelope. Lease never upgrades
 * an existing background identity to interactive.
 */
function kindFromCallerLabel(kindRaw) {
  const kind = String(kindRaw).trim().toLowerCase();
  if (INTERACTIVE_ALIASES.has(kind)) return 'interactive';
  if (BACKGROUND_ALIASES.has(kind)) return 'background';
  return null;
}

function parseWorkloadObject(raw) {
  const id = sanitizeWorkloadId(raw.id ?? raw.feature ?? raw.featureId);
  if (raw.distinguished === false || raw.known === false) return failSafeBackground(id);
  if (WORKLOAD_KIND_SET.has(raw.kind) && WORKLOAD_SOURCES.has(raw.source)) {
    return freezeWorkload({ kind: raw.kind, id, source: raw.source });
  }
  const kindRaw = raw.kind ?? raw.type;
  if (kindRaw == null || kindRaw === '') return failSafeBackground(id);
  const kind = kindFromCallerLabel(kindRaw);
  if (kind) return freezeWorkload({ kind, id, source: 'explicit' });
  return failSafeBackground(id);
}

export function parseWorkload(raw, { requireWorkload = false } = {}) {
  if (raw == null) {
    return requireWorkload
      ? failSafeBackground()
      : freezeWorkload({ kind: 'interactive', id: null, source: 'omitted' });
  }
  if (typeof raw === 'string') return parseWorkload({ kind: raw }, { requireWorkload });
  if (typeof raw !== 'object' || Array.isArray(raw)) return failSafeBackground();
  return parseWorkloadObject(raw);
}

/** Background is sticky: never silently upgrade to interactive. */
export function tightenWorkload(parent, next) {
  if (parent?.kind === 'background' && next?.kind === 'interactive') {
    return freezeWorkload({
      kind: 'background',
      id: next.id ?? parent.id ?? null,
      source: 'fail_safe',
    });
  }
  return next;
}

export function resolveLeaseWorkload(parent, { workload, requireWorkload = false } = {}) {
  if (workload === undefined && !requireWorkload) {
    return parent;
  }
  return tightenWorkload(parent, parseWorkload(workload, { requireWorkload }));
}
