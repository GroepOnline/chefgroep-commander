# ADR-0006: ChatGPT, Cursor, Codex and Kater share Streamable HTTP MCP on the gateway

Status: Accepted (public-edge *path* refined by [ADR-0007](ADR-0007-multiple-ingress-adapters.md))
Date: 2026-08-23
Amended: 2026-09-11
Issue: CHE-167 / ChatGPT replacement path

## Context

Desktop Commander’s ChatGPT path is a hosted vendor remote (`mcp.desktopcommander.app` + Supabase). Cursor and Codex can spawn local **stdio** MCP. ChatGPT cannot: it is a cloud client and only speaks remote MCP over HTTPS (Developer Mode custom connector: Streamable HTTP on a single `/mcp` endpoint, optionally with OAuth).

A stdio-only `packages/mcp-compat` therefore cannot replace Desktop Commander for ChatGPT. Tunneling stdio with ngrok is not the architecture.

## Decision

1. Remote agents use **Streamable HTTP MCP** against `commander-gateway` when they select Commander-backed execution. This gateway is canonical for Commander requests only. Commander is optional across ChefGroep; independent Herdr PTY, ACP, CI and native capability routes retain their own execution authority. Stdio remains a local Commander adapter.
2. The ChatGPT connector talks Streamable HTTP MCP to `commander-gateway`. How that HTTP is reached is an **ingress adapter** (ADR-0007): Cloudflare Access/Tunnel, OpenAI Secure MCP Tunnel, direct private HTTP, or a future adapter. It is **not** Desktop Commander remote and **not** Supabase.
3. Every Commander machine tool call carries explicit `device_id` (and `session_id` / `job_id` once a job exists). PID is a local attribute. Missing `device_id` or PID-only routing **fails closed**.
4. Gateway bind during bootstrap is **loopback only** (`127.0.0.1`). Public or OpenAI-hosted reachability is adapter-owned. No daemon public inbound port.
5. Auth at a public Cloudflare edge is Cloudflare Access (and OAuth if that path requires it). The OpenAI tunnel path authenticates the adapter to OpenAI with a restricted tunnel runtime key; that key is not MCP authorization for `commanderd`. Loopback tests are unauthenticated by design and must not be copied to a public bind.
6. Tool surface toward ChatGPT is Commander primitives (`machine.run`, later `machine.task`), not the donor’s 24-tool catalog or promotional tools.

## Consequences

- CHE-163 protocol types are the body of `tools/call` results; this ADR is the **MCP transport** ChatGPT actually speaks. Ingress adapters are ADR-0007.
- Tailscale is gateway-to-`commanderd`, never ChatGPT-to-device.
- Replacing live Desktop Commander on ChatGPT is blocked until this HTTP path, zero-egress, canary and rollback exist. OpenAI tunnel is optional and is not that gate by itself.

Commander unavailability does not authorize automatic rerouting of side-effecting work to another capability. The caller must explicitly select and authorize a different route under that route's own contract. See [Optional execution routes](../OPTIONAL-EXECUTION-ROUTES.md).
