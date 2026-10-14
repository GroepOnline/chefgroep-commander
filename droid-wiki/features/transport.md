# Transport

## Purpose

All first-party client paths terminate on the same gateway contracts. The transport does not change the addressed device or grant execution authority by itself.

## Available paths

- **Direct HTTP MCP:** loopback gateway, optionally reached through an approved private/edge path.
- **Stdio facade:** `packages/mcp-compat/bin/commander-stdio.mjs` forwards to an existing HTTP gateway. It is not the retained donor server.
- **OpenAI tunnel:** optional pinned outbound adapter; disable it without making core health depend on OpenAI.
- **Private device routing:** `packages/gateway/src/remote-router.mjs` forwards to explicit device gateways over HTTPS, with HTTP accepted only on loopback.

Remote routing checks registry eligibility, establishes an MCP session and reinitializes when the remote session returns 404. Transport sessions are replaceable; device/session/job identities are durable route coordinates.

## Workspace app

`packages/gateway/src/app-surface.mjs` optionally exposes a read-only machine.workspace.inspect tool and `ui://commander/workspace-v1.html`. The HTML in `packages/gateway/ui/workspace.html` presents device/workspace identity and dirty state. It reuses existing inspection and requires configured authentication; it is not a separate file browser backend.

The widget advertises no external connect/resource domains. Enabling `COMMANDER_APP_UI` and an optional HTTPS origin must not widen filesystem authority.

## Modification

Preserve catalog parity across first-party HTTP and stdio. Test authentication, session identity mismatch, bounded messages, unknown remote devices and screenshot hop checks. Gateway, ingress and compatibility tests span multiple directories, so their shared counts should not be summed as independent coverage.

## Key source files

| File | Purpose |
| --- | --- |
| `packages/gateway/src/server.mjs` | MCP HTTP lifecycle |
| `packages/gateway/src/remote-router.mjs` | Private explicit routing |
| `packages/mcp-compat/bin/commander-stdio.mjs` | Stdio framing |
| `packages/gateway/src/app-surface.mjs` | Optional workspace UI contract |
| `packages/ingress-openai-tunnel/src/runtime.mjs` | Optional tunnel runtime |

See [API](../api.md), [gateway](../packages/gateway.md) and [ingress](../packages/ingress.md).
