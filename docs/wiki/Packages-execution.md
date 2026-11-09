# Execution coordinator

## Purpose

The execution package separates application of an operation from verification of its effects. It supports bounded speculation and durable recovery without depending on MCP.

## Model

`normalizeOperation` in `packages/execution/src/model.js` classifies effects as reversible, compensatable or irreversible. Dependencies require either applied or verified state. Irreversible operations default to verified dependencies and no rollback; reversible operations require pre-images, while compensatable operations name compensation actions.

The default speculative depth is 5, maximum 32. Verification defaults to 30 seconds and is capped at 5 minutes. These are coordinator limits, not gateway command timeouts.

## Runtime

`ExecutionCoordinator` in `packages/execution/src/coordinator.js` manages dependency readiness, transitions and taint. `ExecutionRuntime` in `packages/execution/src/runtime.js` runs injected apply, verify, rollback and verifyRollback handlers. It distinguishes unknown effects from known failures and returns reconciliation/recovery states rather than claiming success.

```mermaid
graph LR
    A[Admitted] --> B[Applied]
    B --> C[Verifying]
    C -->|pass| D[Verified]
    C -->|fail| E[Tainted descendants]
    E --> F[Rollback]
    F --> G[Verify rollback]
```

## Modification

Add an adapter rather than placing filesystem or transport logic in the coordinator. The concrete [workspace adapter](Packages-execution-workspace.md) demonstrates durable receipts and postcondition checks. Observer callback failure must not alter execution semantics.

See [execution feature](Execution-Lifecycle.md) and `docs/adr/ADR-0011-async-verification-and-bounded-speculation.md`.

## Key source files

| File | Purpose |
| --- | --- |
| `packages/execution/src/model.js` | Plan validation and limits |
| `packages/execution/src/coordinator.js` | DAG and state transitions |
| `packages/execution/src/ledger.js` | Durable execution records |
| `packages/execution/src/runtime.js` | Scheduling, verification and recovery |

## Scope and history

5 source files and 3 shared execution test files; file ratio 0.60. See [measurement limits](By-the-Numbers.md).
