const ADAPTER_STATES = Object.freeze([
  'disabled',
  'stopped',
  'starting',
  'running',
  'reconnecting',
  'degraded',
  'failed',
]);

/**
 * Provider-neutral adapter snapshot. Core telemetry must use these fields,
 * never vendor-specific names.
 */
export function createAdapterStatus(input = {}) {
  const state = ADAPTER_STATES.includes(input.state) ? input.state : 'stopped';
  return {
    adapter_id: String(input.adapter_id || ''),
    type: String(input.type || ''),
    state,
    healthy: Boolean(input.healthy),
    ready: Boolean(input.ready),
    connections: Number.isFinite(input.connections) ? Number(input.connections) : 0,
    reconnect_count: Number.isFinite(input.reconnect_count) ? Number(input.reconnect_count) : 0,
    last_error_class: input.last_error_class == null ? null : String(input.last_error_class),
    started_at: input.started_at == null ? null : String(input.started_at),
    version: input.version == null ? null : String(input.version),
  };
}

export { ADAPTER_STATES };
