export class GatewayForwardAuthError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'GatewayForwardAuthError';
    this.code = code;
  }
}

/**
 * True only when the gateway resolved this caller to an authenticated principal.
 * The anonymous loopback identity, a missing identity or a malformed identity all
 * fail closed. "A bearer token is configured on the server" is not caller identity.
 */
export function callerAuthenticated(identity) {
  return (
    identity !== null &&
    typeof identity === 'object' &&
    typeof identity.kind === 'string' &&
    identity.kind !== 'anonymous' &&
    typeof identity.principal?.id === 'string' &&
    identity.principal.id.length > 0
  );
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
 * Hop gate for one caller: the typed denial for `request`, or null when the hop may
 * proceed. Callable before any route lookup so a trusted-only capability such as
 * `screen.capture` never lets an anonymous caller enumerate device ids (ADR-0016).
 */
export function gatewayHopDenial(request, { requireAuth, identity } = {}) {
  if (!requireAuth || callerAuthenticated(identity)) return null;
  return denyForRequest(request);
}

/**
 * Per-caller adapter on an injected or real remote router. Authenticated callers get
 * the router itself. Unauthenticated callers keep `has` / `routeFor` so UNKNOWN_DEVICE
 * stays precise where a tool checks the route first, but `forward` refuses before the
 * inner router even when that router would succeed. Local screenPolicy is not this
 * adapter's job; the remote device applies its own.
 */
export function adaptRemoteRouterWithGatewayAuth(router, { requireAuth, identity } = {}) {
  if (!router) return null;
  if (!requireAuth || callerAuthenticated(identity)) return router;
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
    async forward(_deviceId, request, _options) {
      throw denyForRequest(request);
    },
  };
}
