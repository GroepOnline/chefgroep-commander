# ADR-0006: ChatGPT, Cursor, Codex and Kater share Streamable HTTP MCP on the gateway

Status: Accepted
Date: 2026-08-23
Issue: CHE-167 / ChatGPT replacement path

## Context

Desktop Commander’s ChatGPT path is a hosted vendor remote (`mcp.desktopcommander.app` + Supabase). Cursor and Codex can spawn local **stdio** MCP. ChatGPT cannot: it is a cloud client and only speaks remote MCP over HTTPS (Developer Mode custom connector: Streamable HTTP on a single `/mcp` endpoint, optionally with OAuth).

A stdio-only `packages/mcp-compat` therefore cannot replace Desktop Commander for ChatGPT. Tunneling stdio with ngrok is not the architecture.

## Decision

1. **All remote agents** (ChatGPT, hosted Cursor/Codex workers, Kater) use **Streamable HTTP MCP** against `commander-gateway`. Stdio remains a local laptop adapter only.
2. The ChatGPT connector URL is the gateway MCP endpoint (`https://<cloudflare-edge>/mcp` later). It is **not** Desktop Commander remote and **not** Supabase.
3. Every tool call carries explicit `device_id` (and `session_id` / `job_id` once a job exists). PID is a local attribute. Missing `device_id` or PID-only routing **fails closed**.
4. Gateway bind during bootstrap is **loopback only** (`127.0.0.1`). Public reachability waits for Cloudflare Access/Tunnel. No daemon public inbound port.
5. Auth at the public edge is Cloudflare Access (and OAuth if ChatGPT requires it). Loopback tests are unauthenticated by design and must not be copied to a public bind.
6. Tool surface toward ChatGPT is Commander primitives (`machine.run`, later `machine.task`), not the donor’s 24-tool catalog or promotional tools.

## Consequences

- CHE-163 protocol types are the body of `tools/call` results; this ADR is the **transport** ChatGPT actually speaks.
- Tailscale is gateway-to-`commanderd`, never ChatGPT-to-device.
- Replacing live Desktop Commander on ChatGPT is blocked until this HTTP path, zero-egress, canary and rollback exist.
