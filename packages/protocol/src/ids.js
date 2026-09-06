import { randomBytes } from 'node:crypto';
import { assertSegment } from './address.js';

const PREFIXES = new Set(['dev', 'ses', 'job', 'task', 'op', 'exec', 'aud', 'snap', 'blob']);

/**
 * Stable-looking random id: prefix_ + 32 hex chars. Never numeric-only.
 */
export function newId(prefix) {
  if (!PREFIXES.has(prefix)) {
    throw new Error(`unknown id prefix: ${prefix}`);
  }
  const id = `${prefix}_${randomBytes(16).toString('hex')}`;
  if (prefix === 'dev' || prefix === 'ses' || prefix === 'job') {
    assertSegment(prefix === 'dev' ? 'device_id' : prefix === 'ses' ? 'session_id' : 'job_id', id);
  }
  return id;
}
