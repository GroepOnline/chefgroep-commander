import { gateEffectAddress } from '../../graph/src/index.js';
import { newId } from '../../protocol/src/index.js';

/**
 * Effect-tool address. Segment acceptance is the graph gate.
 * Omitted session_id stays ses_default; omitted job_id stays a new job id.
 */
export function requireDeviceAddress(params = {}) {
  const accepted = gateEffectAddress({
    device_id: params.device_id,
    session_id: params.session_id,
    job_id: params.job_id,
    pid: params.pid,
  });
  const session_id = accepted.session_id || 'ses_default';
  const job_id = accepted.job_id || newId('job');
  return {
    device_id: accepted.device_id,
    session_id,
    job_id,
    address: `${accepted.device_id}/${session_id}/${job_id}`,
  };
}
