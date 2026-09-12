# ADR-0016: Authenticate screenshot hops before remote forward

Status: Accepted
Date: 2026-09-12
Related: ADR-0002, ADR-0006, ADR-0008, ADR-0015
Tracker: CHE-222

## Context

`machine.screenshot` is routable through the private device router (ADR-0008). The
settled gateway contract is "route before local policy": an explicit remote
`device_id` is forwarded without consulting this host's `screenPolicy`, because the
portal/X11 decision belongs to the device that owns the desktop.

Until this decision the remote hop authenticated nothing itself. The router adapter
was a no-op whenever a gateway bearer or OAuth adapter was *configured*, and the local
capture path checked the same configuration flag. Both trusted the HTTP layer to have
rejected anonymous callers. `handleRpc` defaults its identity to anonymous, so any
transport or internal caller that reaches the RPC layer without the HTTP 401 path
could forward a remote capture on a gateway that merely had a token on disk.
"A token is configured on the server" is not the caller's identity.

Changing the hop order was deferred in PR #17 and PR #26 as a product decision. This
ADR records it.

## Decision

For `machine.screenshot` the remote hop runs in this order:

1. **Authenticate the caller.** When `screen.capture` requires gateway auth (the
   default), the request identity must be one the gateway resolved to a principal
   (static bearer or OAuth). Anonymous, missing or malformed identity fails closed with
   `-32007 SCREEN_CAPTURE_AUTH_REQUIRED` before any route lookup, so an unauthenticated
   caller learns nothing about which device ids exist and never triggers a capture.
2. **Resolve the device.** `has()` / `routeFor()` on the router keep `UNKNOWN_DEVICE`
   precise for authenticated callers. No capture, no forward and no screen bytes are
   involved in that answer.
3. **Forward.** The per-caller router adapter forwards with the screenshot hop budget.
   The adapter refuses `forward` for an unauthenticated caller even when the inner
   router would succeed, so no code path can skip step 1.

Local `screenPolicy` stays a local-device concern. It is never evaluated for a remote
`device_id`; the remote device applies its own `screen.capture` policy, portal
consent, rate limit and disk budget when it handles the forwarded call. The local
capture path keeps its existing order (`SCREEN_CAPTURE_DISABLED`, then auth, then
policy, then capture) but the auth step now keys on the caller identity as well.

Other tools (`machine.run`, `machine.task`, `machine.job`, `machine.lease`,
`machine.workspace`, `machine.service`) keep their existing order: `UNKNOWN_DEVICE`
ahead of the hop gate, and the same identity-based adapter refusing `forward` with
`GATEWAY_AUTH_REQUIRED` for anonymous callers. Moving them to authenticate-first is a
separate decision because unauthenticated loopback test gateways rely on
`UNKNOWN_DEVICE` for unknown ids.

## Consequences

- ADR-0008's requirement that enabled screen capture needs gateway bearer
  authentication is now enforced at the RPC hop by caller identity, not only at
  startup and at the HTTP layer.
- HTTP-visible behavior is unchanged for authenticated callers and for unauthenticated
  callers of known remote devices. The only visible change is that an unauthenticated
  screenshot request for an unknown remote id returns `SCREEN_CAPTURE_AUTH_REQUIRED`
  instead of `UNKNOWN_DEVICE`.
- `screenRequireAuth: false` remains an explicit opt-out for test gateways; it disables
  the hop gate for all tools as before.
- `handleRpc` binds `callerAuthenticated`, `gatewayHopDenial`, and
  `adaptRemoteRouterWithGatewayAuth` from the HTTP identity *before* JSON-RPC
  `method`/`params.name` dispatch, then reuses those results in the screenshot
  gates. The JSON-RPC method cannot skip the authorization call.
- The adapter signature is `adaptRemoteRouterWithGatewayAuth(router, { requireAuth,
  identity })`. The former `bearerConfigured` knob is ignored; passing it does not
  open the hop.
- No telemetry, public bind, new MCP tool or fleet change is introduced.
