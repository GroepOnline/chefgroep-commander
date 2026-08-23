import { createHash } from 'node:crypto';

/** Genesis previous_hash for the audit chain (64 zero hex chars). */
export const GENESIS_HASH = '0'.repeat(64);

/**
 * RFC-ish canonical JSON: recursively sorted object keys, no extra whitespace.
 * Arrays keep order. `undefined` fields are omitted.
 */
export function canonicalize(value) {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value) {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value && typeof value === 'object') {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] === undefined) continue;
      out[key] = sortKeys(value[key]);
    }
    return out;
  }
  return value;
}

export function sha256hex(input) {
  const buf = typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
  return createHash('sha256').update(buf).digest('hex');
}

/**
 * Application-level chain: sha256(previous_hash + "\\n" + canonical_event).
 * SQLite itself is not append-only; this hash is the tamper-evidence.
 */
export function chainHash(previousHash, canonicalEvent) {
  if (typeof previousHash !== 'string' || !/^[0-9a-f]{64}$/.test(previousHash)) {
    throw new Error('previous_hash must be 64 lowercase hex chars');
  }
  if (typeof canonicalEvent !== 'string') {
    throw new Error('canonical_event must be a string');
  }
  return sha256hex(`${previousHash}\n${canonicalEvent}`);
}
