# ADR-0025: Serverless graph control spine, combo with the resident device leaf

Status: Accepted for source. This does not admit a public Worker deployment and does not move device execution off `commanderd`.
Date: 2026-11-07

## Context

The gateway is already stateless (ADR-0002) and the source agent graph is a generated inventory. That inventory is not a runtime. Keeping a hot control process for every hop still spends idle capacity on work that is pure: classify the operation, accept optional caller identity input, defer capability grants to host policy, require an explicit device for effects, and stop. Caller identity and durable audit are the host's responsibility. Device effects stay local to `commanderd` and cannot move to an isolate.

## Decision

Commander requests are walks on a first-party runtime graph, `packages/graph`.

- Six catalog nodes are serverless (`ingress`, `identity`, `policy`, `address`, `route`, `audit`). Their idle invocation cost is zero. They hold no PTY, job table, or file ledger.
- One catalog node is resident: `commanderd`. It is the minority. The runtime never starts it and rejects any resident handler, on both hosts.
- The gateway is a combo host. It walks the same spine inside the existing process, then its current device path performs the handoff. Tool results keep their present shape.
- A Worker entry can host the same spine. It describes the catalog and returns a plan. It does not invoke the resident leaf, does not fetch outbound, and accepts only loopback URLs. Public Cloudflare ingress stays a separate ADR-0007 adapter.
- The source agent graph remains evidence. Projecting it sets `authority: false` and `executable: false`. A source-graph node is denied as an operation by default; only the four descriptor-only module ids allowlisted by ADR-0026 (`module:packages/graph`, `module:packages/policy`, `module:packages/protocol`, `module:packages/audit`) may be visited as serverless control steps. The source inventory itself stays non-authoritative.
- Graph input is a closed field set. Command text, environment, stdin, secrets, and alternate device fields are rejected before the walk. The route echoes the caller `device_id` and cannot substitute another device or provider.
- The graph does not grant capabilities. Identity and policy steps record that authority stays with the host.

## Consequences

- Control-plane work can run in the gateway process or in a scale-to-zero isolate without a second orchestrator.
- Standing cost stays the device daemon the operator already runs, not a per-hop control process owned by the graph.
- Effectful MCP calls fail closed on the graph before `requireDeviceAddress`, with the same missing-device and PID-only codes.
- A Worker plan is not execution, not a device inventory, and not proof that a device is eligible.
