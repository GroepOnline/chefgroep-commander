# Glossary

Commander uses separate names for transport identity, durable execution identity and evidence. `CONCEPTS.md` is the repository vocabulary; `docs/protocol/v1.md` defines the wire contract.

| Term | Meaning |
| --- | --- |
| Gateway | HTTP/MCP authentication, routing and request coordination in `packages/gateway/src/server.mjs`. |
| commanderd | Native device runtime with reconciliation, search and process-supervisor modes in `crates/commanderd/src/main.rs`. |
| Device | Stable execution destination. A hostname is a label; a PID is not a route. |
| Session | Device-bound cwd/environment context. Distinct from an HTTP MCP session token. |
| Job | One supervised execution with output cursors and lifecycle state. |
| RunResult | Versioned, bounded execution result from `packages/protocol/src/envelope.js`. |
| Request identity | Request, trace, retry and audit correlation metadata from `packages/protocol/src/request-identity.js`. |
| Control lease | Finite ownership of a session, job or workspace, managed by `packages/jobs/src/lease-registry.js`. |
| Policy lease | Request-scoped policy budgets sharing rate/quota accounting; not a control lease. |
| Placement lease | Capacity reservation for a chosen target in `packages/targets/src/placement-lease.js`. |
| Workspace fingerprint | Git workspace state used to reject stale mutations in `packages/files/src/workspace-guard.js`. |
| Applied / verified | Separate operation states. A completed write does not prove its postcondition. |
| Taint | A failed dependency invalidates speculative descendants in `packages/execution/src/coordinator.js`. |
| Snapshot | Durable pre-image metadata and content-addressed file bytes used for recovery. |
| Evidence reference | Digest, byte size and artifact kind, not the artifact payload or a fetch URL. |
| Provider | Optional target lifecycle implementation, such as Daytona. |
| Ingress | Optional client-to-gateway transport adapter. Tailscale is the separate private fleet path. |
| Donor | Pinned upstream source retained for behavior and licensing evidence. |
| Exact-head latch | `merge-gate` success plus a fresh independent approval on the same PR-head OID. |
| Peeled commit | The commit beneath an annotated tag, used for artifact source identity. |

Continue with [data models](../reference/data-models.md) or [architecture](architecture.md).
