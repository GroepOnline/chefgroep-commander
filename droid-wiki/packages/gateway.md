# Gateway

## Purpose

The gateway exposes the compact machine.* MCP catalog and composes authentication, policy, routing and device-local adapters. It binds only to loopback.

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

Add a tool only when it belongs in the compact catalog; update schema, authorization, remote routing and tests together. Service control in `packages/gateway/src/service-control.mjs` plans mutating systemd actions by default and requires explicit apply. The optional [workspace app](../features/transport.md) reuses workspace inspection rather than creating a second filesystem implementation.

See [API](../api.md), [transport](../features/transport.md) and [configuration](../reference/configuration.md).

## Key source files

| File | Purpose |
| --- | --- |
| `packages/gateway/src/server.mjs` | MCP catalog, handlers and HTTP lifecycle |
| `packages/gateway/src/cli.mjs` | Configuration and startup |
| `packages/gateway/src/oauth.mjs` | Resource-server authentication |
| `packages/gateway/src/remote-router.mjs` | Explicit remote routing |
| `packages/gateway/src/app-surface.mjs` | Optional read-only workspace widget |

## Scope and history

13 source files and 21 test-tree files under the gateway scope; test/source file ratio 1.62. See [measurement limits](../by-the-numbers.md).
