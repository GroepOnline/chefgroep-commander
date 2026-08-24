export class AffinityError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AffinityError';
  }
}

/**
 * Pull optional protocol address fields off a donor MCP args object.
 * Donor schemas may still require `pid`; extra keys are not a cross-device route.
 */
export function pickAddress(args) {
  if (!args || typeof args !== 'object') return {};
  const out = {};
  for (const key of ['device_id', 'session_id', 'job_id']) {
    if (typeof args[key] === 'string' && args[key].length > 0) out[key] = args[key];
  }
  if (typeof args.pid === 'number' && Number.isInteger(args.pid)) out.pid = args.pid;
  return out;
}

export function assertDeviceAffinity(requestedDeviceId, localDeviceId) {
  if (requestedDeviceId && requestedDeviceId !== localDeviceId) {
    throw new AffinityError(
      `session cannot be resumed on another device (requested ${requestedDeviceId}, local ${localDeviceId})`,
    );
  }
}
