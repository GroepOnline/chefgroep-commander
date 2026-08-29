export class GatewayForwardAuthError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'GatewayForwardAuthError';
    this.code = code;
  }
}

function denyForRequest(request) {
  const name = request?.params?.name;
  if (name === 'machine.screenshot') {
    return new GatewayForwardAuthError(
      'screen capture requires gateway bearer authentication',
      'SCREEN_CAPTURE_AUTH_REQUIRED',
    );
  }
  return new GatewayForwardAuthError(
    'remote hop requires gateway bearer authentication',
    'GATEWAY_AUTH_REQUIRED',
  );
}

/**
 * Adapter on an injected or real remote router: gateway bearer before forward.
 * `has` / route lookup stay available so UNKNOWN_DEVICE is still precise.
 * Local screenPolicy is not this adapter's job.
 */
export function adaptRemoteRouterWithGatewayAuth(router, { requireAuth, bearerConfigured } = {}) {
  if (!router) return null;
  if (!requireAuth || bearerConfigured) return router;
  return {
    get size() {
      return router.size;
    },
    has(deviceId) {
      return router.has?.(deviceId);
    },
    routeFor(deviceId) {
      return router.routeFor?.(deviceId);
    },
    async forward(deviceId, request, _options) {
      throw denyForRequest(request);
    },
  };
}
