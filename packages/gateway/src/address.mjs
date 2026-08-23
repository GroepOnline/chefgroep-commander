/** Commander address: device_id/session_id/job_id. PID is never a route key. */

export function requireDeviceAddress(params = {}) {
  const deviceId = typeof params.device_id === 'string' ? params.device_id.trim() : '';
  const sessionId = typeof params.session_id === 'string' ? params.session_id.trim() : '';
  const jobId = typeof params.job_id === 'string' ? params.job_id.trim() : '';
  const pid = params.pid;

  if (!deviceId) {
    const err = new Error(
      pid
        ? 'PID_ONLY_ROUTING_FORBIDDEN: pid is a local attribute; device_id is required'
        : 'device_id is required',
    );
    err.code = pid ? 'PID_ONLY_ROUTING_FORBIDDEN' : 'MISSING_DEVICE_ID';
    throw err;
  }

  return {
    device_id: deviceId,
    session_id: sessionId || 'default',
    job_id: jobId || null,
    address: jobId
      ? `${deviceId}/${sessionId || 'default'}/${jobId}`
      : `${deviceId}/${sessionId || 'default'}`,
  };
}

export function boundWindow(text, max = 8192) {
  const value = text ?? '';
  if (value.length <= max) {
    return { text: value, truncated: false, cursor: value.length };
  }
  return {
    text: value.slice(value.length - max),
    truncated: true,
    cursor: value.length,
  };
}
