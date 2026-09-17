import { redact } from '../../audit/src/redact.js';
import { RUN_STATUSES, makeAddress } from '../../protocol/src/index.js';

export const EVIDENCE_ARTIFACT_KINDS = Object.freeze([
  'stdout',
  'stderr',
  'patch',
  'manifest',
  'snapshot',
  'rollback',
  'test',
]);
export const BRAIN_STATEMENT_MAX_CHARS = 256;
export const BRAIN_STATEMENT_MAX_BYTES = 512;
export const BRAIN_STATEMENT_MAX_REFS = 32;

const ARTIFACT_KINDS = new Set(EVIDENCE_ARTIFACT_KINDS);
const RUN_STATUS_SET = new Set(RUN_STATUSES);
const SHA256_RE = /^[0-9a-f]{64}$/;
const CONTENT_ID_RE = /^sha256:([0-9a-f]{64})$/;
const REFERENCE_ID_RE = /^[A-Za-z][A-Za-z0-9._:-]{0,255}$/;
const EVIDENCE_REF_KEYS = new Set(['id', 'sha256', 'bytes', 'kind', 'snapshot_id', 'audit_id']);
const BRAIN_STATEMENT_KEYS = new Set(['statement', 'evidence_refs']);
const NON_PRINTABLE_RE = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/u;
const ADDITIONAL_SECRET_PATTERNS = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
  /\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@/i,
  /\b(?:gh[ousr]_|glpat-|npm_|xox[baprs]-|dtn_)[A-Za-z0-9_-]{10,}\b/,
  /\b(?:password|token|secret|api[_ -]?key|authorization)\s+is\s+\S+/i,
];

export class EvidenceValidationError extends Error {
  constructor(message, { cause } = {}) {
    super(message, { cause });
    this.name = 'EvidenceValidationError';
  }
}

function record(value, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new EvidenceValidationError(`${name} must be an object`);
  }
  return value;
}

function exactKeys(value, allowed, name) {
  for (const key of Object.keys(value)) {
    if (!allowed.has(key)) {
      throw new EvidenceValidationError(`${name} contains unsupported field ${key}`);
    }
  }
}

function containsSecretLikeValue(text) {
  if (redact(text) !== text) return true;
  return ADDITIONAL_SECRET_PATTERNS.some((pattern) => pattern.test(text));
}

function optionalReferenceId(value, name) {
  if (value == null) return null;
  if (typeof value !== 'string' || !REFERENCE_ID_RE.test(value)) {
    throw new EvidenceValidationError(`${name} must be a bounded opaque identifier`);
  }
  if (containsSecretLikeValue(value)) {
    throw new EvidenceValidationError(`${name} contains a secret-like value`);
  }
  return value;
}

/**
 * Create an immutable content-addressed reference. `bytes` is a size, never
 * artifact content; unsupported payload fields are rejected.
 */
export function createEvidenceRef(input = {}) {
  const value = record(input, 'EvidenceRef');
  exactKeys(value, EVIDENCE_REF_KEYS, 'EvidenceRef');
  if (!ARTIFACT_KINDS.has(value.kind)) {
    throw new EvidenceValidationError(`unsupported evidence kind ${JSON.stringify(value.kind)}`);
  }
  if (typeof value.id !== 'string') {
    throw new EvidenceValidationError('EvidenceRef.id must be a sha256 content ID');
  }
  const contentId = CONTENT_ID_RE.exec(value.id);
  if (!contentId || !SHA256_RE.test(value.sha256) || contentId[1] !== value.sha256) {
    throw new EvidenceValidationError('EvidenceRef.id must match its sha256 digest');
  }
  if (!Number.isSafeInteger(value.bytes) || value.bytes < 0) {
    throw new EvidenceValidationError('EvidenceRef.bytes must be a non-negative safe integer size');
  }
  const snapshotId = optionalReferenceId(value.snapshot_id, 'EvidenceRef.snapshot_id');
  const auditId = optionalReferenceId(value.audit_id, 'EvidenceRef.audit_id');
  return Object.freeze({
    id: value.id,
    sha256: value.sha256,
    bytes: value.bytes,
    kind: value.kind,
    ...(snapshotId == null ? {} : { snapshot_id: snapshotId }),
    ...(auditId == null ? {} : { audit_id: auditId }),
  });
}

function printableStatement(value) {
  if (typeof value !== 'string' || value.length === 0 || value !== value.trim()) {
    throw new EvidenceValidationError('BrainStatement.statement must be non-empty and trimmed');
  }
  if (NON_PRINTABLE_RE.test(value)) {
    throw new EvidenceValidationError(
      'BrainStatement.statement must be printable single-line text'
    );
  }
  if ([...value].length > BRAIN_STATEMENT_MAX_CHARS) {
    throw new EvidenceValidationError(
      `BrainStatement.statement exceeds ${BRAIN_STATEMENT_MAX_CHARS} characters`
    );
  }
  if (Buffer.byteLength(value, 'utf8') > BRAIN_STATEMENT_MAX_BYTES) {
    throw new EvidenceValidationError(
      `BrainStatement.statement exceeds ${BRAIN_STATEMENT_MAX_BYTES} bytes`
    );
  }
  if (containsSecretLikeValue(value)) {
    throw new EvidenceValidationError('BrainStatement.statement contains a secret-like value');
  }
  return value;
}

export function createBrainStatement(input = {}) {
  const value = record(input, 'BrainStatement');
  exactKeys(value, BRAIN_STATEMENT_KEYS, 'BrainStatement');
  const statement = printableStatement(value.statement);
  if (!Array.isArray(value.evidence_refs)) {
    throw new EvidenceValidationError('BrainStatement.evidence_refs must be an array');
  }
  if (value.evidence_refs.length > BRAIN_STATEMENT_MAX_REFS) {
    throw new EvidenceValidationError(
      `BrainStatement.evidence_refs exceeds ${BRAIN_STATEMENT_MAX_REFS} references`
    );
  }
  const evidenceRefs = value.evidence_refs.map((item) => createEvidenceRef(item));
  const identities = new Set();
  for (const ref of evidenceRefs) {
    const identity = `${ref.kind}:${ref.id}`;
    if (identities.has(identity)) {
      throw new EvidenceValidationError(
        `BrainStatement contains duplicate evidence ref ${identity}`
      );
    }
    identities.add(identity);
  }
  return Object.freeze({
    statement,
    evidence_refs: Object.freeze(evidenceRefs),
  });
}

function validateBlobRef(blobRef, stream, cursor) {
  const value = record(blobRef, `${stream}_blob_ref`);
  const allowed = new Set(['kind', 'id', 'sha256', 'bytes']);
  exactKeys(value, allowed, `${stream}_blob_ref`);
  if (value.kind !== 'sha256') {
    throw new EvidenceValidationError(`${stream}_blob_ref.kind must be sha256`);
  }
  if (value.bytes !== cursor) {
    throw new EvidenceValidationError(`${stream}_blob_ref.bytes must match ${stream}_cursor`);
  }
  return value;
}

function evidenceRefForStream(runResult, stream) {
  const output = runResult[stream];
  const cursor = runResult[`${stream}_cursor`];
  const blobRef = runResult[`${stream}_blob_ref`];
  if (typeof output !== 'string' || !Number.isSafeInteger(cursor) || cursor < 0) {
    throw new EvidenceValidationError(`${stream} window and cursor are invalid`);
  }
  const windowBytes = Buffer.byteLength(output, 'utf8');
  if (blobRef == null) {
    if (cursor !== windowBytes) {
      throw new EvidenceValidationError(
        `${stream}_blob_ref is required when the output window is truncated`
      );
    }
    return null;
  }
  if (cursor <= windowBytes) {
    throw new EvidenceValidationError(`${stream}_blob_ref requires a truncated output window`);
  }
  const validated = validateBlobRef(blobRef, stream, cursor);
  return createEvidenceRef({
    id: validated.id,
    sha256: validated.sha256,
    bytes: validated.bytes,
    kind: stream,
    snapshot_id: runResult.snapshot_id,
    audit_id: runResult.audit_id,
  });
}

function runAddress(runResult) {
  try {
    return makeAddress(runResult);
  } catch (error) {
    throw new EvidenceValidationError('run result has an invalid execution address', {
      cause: error,
    });
  }
}

function defaultRunStatement(runResult, address) {
  if (!RUN_STATUS_SET.has(runResult.status)) {
    throw new EvidenceValidationError(
      `run result has unsupported status ${JSON.stringify(runResult.status)}`
    );
  }
  const outcome =
    runResult.status === 'exited' && Number.isInteger(runResult.exit_code)
      ? `exited with code ${runResult.exit_code}`
      : runResult.status;
  return `Run ${address.job_id} ${outcome}.`;
}

/**
 * Turn an existing bounded RunResult into portable identifiers and a compact
 * Brain statement. Output windows are validated for truncation but never
 * copied into the returned value.
 */
export function buildRunEvidence(runResult, { statement } = {}) {
  const value = record(runResult, 'run result');
  const address = runAddress(value);
  const generatedStatement = defaultRunStatement(value, address);
  const evidenceRefs = ['stdout', 'stderr']
    .map((stream) => evidenceRefForStream(value, stream))
    .filter((ref) => ref != null);
  const brainStatement = createBrainStatement({
    statement: statement ?? generatedStatement,
    evidence_refs: evidenceRefs,
  });
  return Object.freeze({
    evidence_refs: brainStatement.evidence_refs,
    brain_statement: brainStatement,
  });
}
