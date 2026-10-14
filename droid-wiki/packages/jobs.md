# Jobs

## Purpose

The jobs package owns the Node-side session and job contracts and bridges to commanderd. It also supplies leases, retry identity storage and runtime diagnostics.

## Key abstractions

`JobSupervisor` in `packages/jobs/src/supervisor.js` coordinates execution with policy and audit. `CommanderdClient` in `packages/jobs/src/commanderd-client.js` manages a persistent native child, readiness, correlated requests and shutdown. `SessionStore` in `packages/jobs/src/session.js` carries device-bound session state.

`OutputRing` in `packages/jobs/src/ring.js` retains bounded output, defaulting to 1 MiB. Protocol result windows are a separate 8 KiB presentation bound. `packages/jobs/src/wait.js` defines exit, regex, idle and timeout waits; the current gateway run catalog advertises only exit waiting.

## Durable control state

The gateway composes separate JSON stores for runtime records, semantic idempotency and finite ownership leases. `IdempotencyStore` in `packages/jobs/src/idempotency-store.js` rejects retry-key argument conflicts. `LeaseRegistry` in `packages/jobs/src/lease-registry.js` manages owner/TTL authority; it is distinct from target capacity reservations.

`packages/jobs/src/runtime-health.js` reports corrupt or wrong-device ledgers, missing native binaries and lost records. A configured but unusable native runtime is not silently treated as healthy compatibility mode.

## Modification

Keep address affinity, process cleanup, audit joins and restart tests together when changing execution. Inject native clients in tests rather than depending on the operator's live runtime. See [execution](../features/execution.md) and [debugging](../development/debugging.md).

## Key source files

| File | Purpose |
| --- | --- |
| `packages/jobs/src/supervisor.js` | Policy-aware Node supervision |
| `packages/jobs/src/commanderd-client.js` | Native JSON-lines client |
| `packages/jobs/src/runtime-ledger.js` | Durable Node ledger adapter |
| `packages/jobs/src/idempotency-store.js` | Semantic retry cache |
| `packages/jobs/src/lease-registry.js` | Finite control ownership |
| `packages/jobs/src/env.js` | Child environment allowlist |

## Scope and history

21 source files and 21 test-tree files; file ratio 1.00. See [measurement limits](../by-the-numbers.md).
