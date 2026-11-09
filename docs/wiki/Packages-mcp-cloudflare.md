# Cloudflare MCP

## Purpose

`@chefgroep/commander-mcp-cloudflare` is a loopback-only Cloudflare Worker
speaking MCP at `/mcp`. It is a contract surface, not an execution engine: its
authless tools report Commander operator facts that are already public in this
repository.

## Tools and boundary

| Tool | Behavior |
| --- | --- |
| `commander_health` | Reports the Worker is up. |
| `commander_identity` | Name, version and MCP protocol versions. |
| `gateway_contract` | Documented loopback gateway bind (`127.0.0.1:18791`). |
| `local_action` | Disabled compatibility endpoint; fixed disabled error. |

`local_action` preserves fail-closed ChefGroep Auth (Authentik OIDC) requiring
both `commander:read` and `commander:execute`, then still returns the fixed
disabled result. Its input schema accepts no command or action; crafted
requests cannot bypass the disabled state. It never starts a process, reads
command output or forwards to a loopback executor. The earlier free-command
executor and port-8789 launcher were removed.

Execution can only return through a separately reviewed typed action contract
using central Commander policy, bounded supervision and audit. OAuth alone is
not that boundary.

## Modification

Keep contract tools authless and free of mutable state. Any new action surface
requires its own ADR, admission tests and fail-closed absence of executors.

## Key source files

| File | Purpose |
| --- | --- |
| `packages/mcp-cloudflare/src/` | Worker MCP contract tools (5 source files) |
| `tests/` Cloudflare/gateway scopes | Disabled-endpoint and auth regression tests |

## Scope and history

5 source files; Cloudflare contract coverage is shared with the gateway/ingress
test scopes. See [measurement limits](By-the-Numbers.md) and
[security model](Security-and-Policy.md).
