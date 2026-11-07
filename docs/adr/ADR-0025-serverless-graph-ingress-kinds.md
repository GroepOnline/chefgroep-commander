# ADR-0025: Serverless graph ingress kinds (stdio, http, worker)

Status: Proposed
Date: 2026-11-07

## Context

ADR-0024 modeled ingress as a single serverless node. Commander actually admits three first-party transports before the shared control spine: MCP stdio (`mcp-compat`), Streamable HTTP on `commander-gateway`, and the loopback graph Worker entry. Those transports must be named on a walk without pulling in optional `packages/ingress*` adapters or opening sockets inside `packages/graph`.

## Decision

- The runtime catalog lists three serverless ingress nodes: `ingress_stdio`, `ingress_http`, and `ingress_worker`. They share invocation and standing cost with the other serverless nodes.
- A walk names exactly one ingress kind via the `ingress` field (`stdio` | `http` | `worker`). When omitted, `gateway` defaults to `http` and `worker` defaults to `worker`.
- Unknown ingress kinds fail with `GRAPH_UNKNOWN_INGRESS` before identity or policy.
- The spine after ingress is unchanged: identity, policy, optional address/route, audit, and commanderd handoff for effects.

## Consequences

- The catalog has eight serverless nodes and remains majority-serverless with zero idle invocation cost for the spine.
- Effect walks through the gateway pass `ingress: 'http'` at the handoff gate.
- Public tunnel or Cloudflare ingress adapters (ADR-0007) stay outside this catalog until a later ADR maps them onto these kinds.
