/**
 * Parses COMMANDER_EXEC_POLICY_CLASS. Sandboxed exec now fails closed on
 * backends that cannot install OS isolation, so deployments that
 * intentionally grant ambient-authority execution must opt in with the
 * trusted class here; the default stays sandboxed.
 *
 * @param {string | undefined} raw environment value
 * @returns {'sandboxed' | 'trusted'}
 */
export function resolveExecPolicyClass(raw) {
  const value = String(raw || 'sandboxed').trim().toLowerCase();
  if (!['sandboxed', 'trusted'].includes(value)) {
    throw new Error('COMMANDER_EXEC_POLICY_CLASS must be sandboxed or trusted');
  }
  return value;
}
