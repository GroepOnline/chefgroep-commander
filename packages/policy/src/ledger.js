import { sanitizeWorkloadId } from './workload.js';

const ACTIONS = new Set(['exec', 'write', 'screen', 'capture']);
const DECISIONS = new Set(['allow', 'deny']);
const DEFAULT_LIMIT = 512;

function principalView(principal) {
  return Object.freeze({
    id: String(principal?.id || 'anonymous'),
    kind: String(principal?.kind || 'unknown'),
  });
}

function asIsoTimestamp(value, nowMs) {
  if (typeof value === 'string' && value && !Number.isNaN(Date.parse(value))) {
    return new Date(value).toISOString();
  }
  const ms = typeof value === 'number' ? value : nowMs;
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return new Date(nowMs).toISOString();
  return date.toISOString();
}

function asAction(value) {
  const action = String(value || '');
  if (action === 'capture') return 'screen';
  if (ACTIONS.has(action)) return action;
  return 'exec';
}

function asDecision(value) {
  return DECISIONS.has(value) ? value : 'deny';
}

function asReason(value) {
  if (value == null || value === '') return null;
  return String(value).slice(0, 64);
}

/**
 * In-process attributable quota ledger. Not Brain/ChefShare, not audit FTS.
 * Records are an allowlisted shape: no env dumps, secrets, commands, or terminal.
 */
export class QuotaLedger {
  constructor({ limit = DEFAULT_LIMIT } = {}) {
    this._limit = Number.isFinite(limit) && limit > 0 ? limit : DEFAULT_LIMIT;
    /** @type {object[]} */
    this._records = [];
  }

  record(entry = {}, nowMs = Date.now()) {
    const workloadKind = entry.workload?.kind === 'interactive' ? 'interactive' : 'background';
    const feature = sanitizeWorkloadId(entry.workload?.id ?? entry.feature);
    const rec = Object.freeze({
      schema_version: 1,
      principal: principalView(entry.principal),
      workload_kind: workloadKind,
      feature,
      action: asAction(entry.action),
      decision: asDecision(entry.decision),
      reason: asReason(entry.reason),
      timestamp: asIsoTimestamp(entry.timestamp, nowMs),
    });
    this._records.push(rec);
    if (this._records.length > this._limit) {
      this._records.splice(0, this._records.length - this._limit);
    }
    return rec;
  }

  records() {
    return this._records.slice();
  }
}
