# Gateway

## Purpose

The gateway exposes the compact machine.*/target.* MCP catalog and composes authentication, policy, routing, the control-graph runtime and device-local adapters. It binds loopback by default; an optional `COMMANDER_FLEET_HOST` remote listener is refused unless authentication is configured.

## Layout and entry points

`packages/gateway/src/cli.mjs` reads deployment configuration and starts `createGateway` from `packages/gateway/src/server.mjs`. The server constructs supervisors, request-scoped policy, idempotency storage, control leases and workspace transactions. The package therefore contains local composition state even though the design assigns durable execution ownership to devices.

## Request lifecycle

1. Authenticate `/mcp` with configured bearer or optional OAuth introspection.
2. Establish or validate the identity-bound MCP session.
3. Resolve the named device. Remote calls use `RemoteDeviceRouter` in `packages/gateway/src/remote-router.mjs`.
4. Apply tool-specific validation and policy, then call the local runtime or workspace adapter.
5. Return structured content and bounded errors.

`GET /healthz` reports runtime mode, persistence, native availability and startup-bound release identity. HTTP 200 alone is not healthy-runtime evidence. The GET MCP event-stream response is a short connection probe, not proof of a continuous job-event stream.

## Modification

Add a tool only when it belongs in the compact catalog; update schema, authorization, remote routing and tests together. Service control in `packages/gateway/src/service-control.mjs` plans mutating systemd actions by default and requires explicit apply. The optional [workspace app](Feature-Transport.md) reuses workspace inspection rather than creating a second filesystem implementation.

See [API](API.md), [transport](Feature-Transport.md) and [configuration](Reference-Configuration.md).

## Key source files

| File | Purpose |
| --- | --- |
| `packages/gateway/src/server.mjs` | MCP catalog, handlers and HTTP lifecycle |
| `packages/gateway/src/cli.mjs` | Configuration and startup |
| `packages/gateway/src/oauth.mjs` | Resource-server authentication |
| `packages/gateway/src/remote-router.mjs` | Explicit remote routing |
| `packages/gateway/src/app-surface.mjs` | Optional read-only workspace widget |

## Scope and history

16 source files; the gateway test scope is shared with transport/app-surface suites, so file ratios are not independent coverage. See [measurement limits](By-the-Numbers.md).
