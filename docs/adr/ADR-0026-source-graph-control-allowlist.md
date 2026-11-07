# ADR-0026: Allowlisted source-graph control steps

Status: Proposed
Date: 2026-11-07

## Context

ADR-0025 makes `docs/graph/agent-graph.json` evidence. Projecting that document sets `authority: false` and `executable: false`, and a source-graph node is not an operation. The inventory is still the map of declared clients, modules, tools, jobs, and tests. A control walk needs a way to name a few of those nodes without turning the rest of the file into a route table.

The generator's own evidence policy says imports and declarations are not live calls. Following source-graph edges, or treating every `module:*` and `tool:*` id as executable, would invent runtime that the document does not prove.

## Decision

`packages/graph` keeps the document non-authoritative. It adds an explicit allowlist of source-graph node ids that may be visited as serverless control steps:

- `module:packages/graph`
- `module:packages/policy`
- `module:packages/protocol`
- `module:packages/audit`

`projectSourceGraph` still returns `authority: false` and `executable: false` for the document. The allowlisted projection is the only executable part (`control.executable: true`, `control.authority: false`). Every other node is the remainder: `authority: false`, `executable: false`.

A walk may use an allowlisted id in two ways:

- as an operation, which settles on the serverless spine and does not hand off;
- as `source_route` on a catalog operation, which records that the step was visited.

Any other id from the source document, used as an operation or as `source_route`, fails with `GRAPH_SOURCE_NODE_REJECTED`. Catalog effect operations are unchanged: they require an explicit `device_id`, reject command text and other closed-field violations, and hand off to `commanderd` with `resident_invoked: false`. A source-node operation cannot carry `device_id`, `session_id`, `job_id`, `pid`, or `source_route`. The runtime's `source_graph_authority` stays false.

The visit is a descriptor. It does not import the named package, open the audit store, fetch, listen, or start `commanderd`.

These ids are intentionally absent from the allowlist:

- `module:crates/commanderd`, because that node is the resident leaf;
- `module:packages/gateway`, because the gateway is the standing combo host;
- `module:packages/ingress`, `module:packages/ingress-openai-tunnel`, and `module:packages/mcp-cloudflare`, because they are network adapters;
- `tool:machine.*` and the jobs, files, targets, tasks, and execution modules, because those are device effects already covered by catalog operations and the commanderd handoff.

Source-graph edges are not walked. The allowlist is code, not a projection of neighbours.

## Consequences

- Control plans can name a declared serverless step from the source inventory without making that inventory an authority or a device route.
- Adding a source node to the allowlist that is missing from `docs/graph/agent-graph.json` fails projection closed.
- Renaming one of the four modules fails the projection test until the allowlist is updated on purpose.
- This ADR is Proposed. ADR-0025 remains the accepted decision that the source document is not execution authority and that `commanderd` stays the resident leaf. Accepting this ADR is the review step that admits the allowlisted exception.
- No public bind and no egress are added. The Worker entry stays loopback-only.
