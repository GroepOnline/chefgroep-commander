# Architecture

Commander separates transport, authorization and device-local execution. The architectural goal is a stateless control plane with durable device state; the current gateway composition also contains local session maps, lease stores and runtime adapters.

## Request path

```mermaid
graph LR
    C[Agent or operator] -->|MCP over HTTP| G[commander-gateway]
    C -->|stdio| S[commander-stdio facade]
    S -->|HTTP MCP| G
    I[Optional ingress adapter] -->|loopback HTTP| G
    G -->|authorize| P[Policy and device registry]
    G -->|explicit remote device| R[Private remote gateway]
    R -->|local execution| N[commanderd supervisor]
    G -->|local execution| N
    G -->|workspace operations| F[File engine]
    G -->|target.prepare| T[Target fabric]
    T -->|provider API| D[Daytona sandbox]
    G -->|events| A[Audit and evidence contracts]
```

`packages/gateway/src/server.mjs` constructs the request handlers and local adapters. `packages/gateway/src/remote-router.mjs` routes an explicit device to another gateway; it does not speak directly to a public daemon socket. `packages/jobs/src/commanderd-client.js` starts a persistent `supervise-json` child and exchanges correlated JSON lines.

## Implementation versus target design

| Boundary | Current evidence |
| --- | --- |
| Gateway never owns shell semantics | Execution is delegated, but `packages/gateway/src/server.mjs` composes local supervisors and maintains transport sessions. Stateless does not mean the process has no state. |
| Device-local runtime | `crates/commanderd/src/process.rs` and `crates/commanderd/src/runtime.rs` own native process supervision and reconciliation. Restart is not live-process migration. |
| Transactional storage | Gateway workspaces currently use the Node engine in `packages/files/src/engine.js`. The Rust snapshot library in `crates/commanderd/src/snapshot.rs` is a separate implementation, not a documented gateway snapshot RPC. |
| Sandboxing | `packages/policy/src/linux.js` detects kernel features but explicitly does not apply a kernel sandbox. A policy class is not containment proof. |
| Device enrollment | Keypair pairing and signed execution leases in `docs/adr/ADR-0017-device-enrollment-and-signed-execution-leases.md` are proposed. Current forwarding supports configured bearer credentials. |

## State and evidence

The address is `device_id/session_id/job_id`; a PID cannot identify work across devices. Durable JSON ledgers, owner leases and idempotency records live beneath configured device state. SQLite audit records use a hash chain and redacted FTS5 metadata. Evidence contracts describe content-addressed references; they do not themselves upload to ChefShare or Brain.

First-party source is predominantly JavaScript: 20,677 physical lines, followed by TypeScript 7,576, Rust 4,696, shell 1,965, HTML 242 and SQL 101. This excludes donor code and external test files; Rust inline tests remain included. See [by the numbers](../by-the-numbers.md).

Key sources: `docs/ARCHITECTURE.md`, `packages/gateway/src/server.mjs`, `packages/jobs/src/commanderd-client.js`, `packages/audit/src/schema.sql`.

Next: [execution](../features/execution.md), [transport](../features/transport.md), [security boundaries](../security.md).
