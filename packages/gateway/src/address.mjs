import {
  AddressError,
  formatAddress,
  isPidOnlyRoute,
  makeAddress,
  newId,
} from '../../protocol/src/index.js';

/** Tool-arg gate: device_id required; PID is never a route key. */
export function requireDeviceAddress(params = {}) {
  const deviceId = typeof params.device_id === 'string' ? params.device_id.trim() : '';
  const sessionId = typeof params.session_id === 'string' ? params.session_id.trim() : '';
  const jobId = typeof params.job_id === 'string' ? params.job_id.trim() : '';
  const pid = params.pid;

  if (!deviceId) {
    const err = new Error(
      pid || isPidOnlyRoute(pid)
        ? 'PID_ONLY_ROUTING_FORBIDDEN: pid is a local attribute; device_id is required'
        : 'device_id is required',
    );
    err.code = pid ? 'PID_ONLY_ROUTING_FORBIDDEN' : 'MISSING_DEVICE_ID';
    throw err;
  }

  try {
    const address = makeAddress({
      device_id: deviceId,
      session_id: sessionId || 'ses_default',
      job_id: jobId || newId('job'),
    });
    return { ...address, address: formatAddress(address) };
  } catch (err) {
    if (err instanceof AddressError) {
      const wrapped = new Error(err.message);
      wrapped.code = 'INVALID_ADDRESS';
      throw wrapped;
    }
    throw err;
  }
}
