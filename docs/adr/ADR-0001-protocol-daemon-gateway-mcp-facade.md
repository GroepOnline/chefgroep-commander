# ADR-0001: Commander is protocol + daemon + gateway; MCP is a facade

Status: Accepted
Date: 2026-08-23
Issue: CHE-161 / CHE-163

## Context

Desktop Commander is an MCP server process. Agents talk to tools (`start_process`, `read_output`, …) that own PTY, files, and config in the same Node process. That couples transport, authorization, and durable execution, and it forces clients into round-trips.

ChefGroep needs one execution substrate behind ChatGPT, Cursor, Codex, and Kater without exploding native tool counts.

## Decision

Commander is three layers:

1. **Protocol** — versioned types (`Device`, `Session`, `Job`, `RunRequest`, `RunResult`, …) independent of MCP.
2. **`commanderd`** — device-local stateful daemon (PTY, jobs, files, search, audit, snapshots).
3. **`commander-gateway`** — stateless auth, policy, routing, MCP/HTTP adapters.

MCP is an adapter. Kater remains a compact native gateway; Commander hangs behind adapters/chains, not 30 new top-level tools.

## Consequences

- Donor MCP tool names may exist temporarily in `packages/mcp-compat` for compatibility tests.
- New work lands in protocol/daemon/gateway, not by growing `server.ts`.
- Consumers should read structured results, not parse terminal strings.
