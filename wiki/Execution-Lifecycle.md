# Execution lifecycle

## Identity and addressing

Canonical address:

```text
<device_id>/<session_id>/<job_id>
```

A session is bound to one device. A job is bound to one session and device. PID is a local process attribute, never a cross-device route key.

## Operation state model

The DAG and asynchronous verifier live in `packages/execution`; concrete workspace
handlers live in `packages/execution-workspace`. They are library contracts,
not a claim that every gateway `machine.run` or `machine.task` call currently
passes through the DAG runtime. Gateway job/task lifecycles remain separate.

```mermaid
stateDiagram-v2
  [*] --> Received
  Received --> Denied: identity/policy/target failure
  Received --> Accepted: contract valid
  Accepted --> Running
  Running --> Applied: effect completed
  Running --> Failed: known not applied
  Running --> Unknown: effect uncertain
  Applied --> Verifying
  Verifying --> Verified
  Verifying --> Tainted: definitive verification failure
  Verifying --> Unknown: timeout or verifier exception
  Tainted --> Compensating
  Compensating --> RollbackVerifying
  RollbackVerifying --> RolledBack
  RollbackVerifying --> RecoveryFailed
  Verified --> [*]
  Denied --> [*]
  Failed --> [*]
  RolledBack --> [*]
  RecoveryFailed --> [*]
  Unknown --> Reconciliation
  Reconciliation --> [*]
```

## `machine.run`

Deterministic execution with a wait policy:

| Wait policy | Call returns when | Process lifetime |
| --- | --- | --- |
| `exit` | process exits | timeout kills the process group |
| `regex` | output matches | job may continue |
| `idle` | no new output for the idle window | job may continue |
| `timeout` | deadline passes | job remains until cancel/exit |

The result contains bounded stdout/stderr windows, absolute cursors, duration, full address, optional local PID, changed files, snapshot and audit references.

## `machine.task`

Bounded autonomous work may perform multiple run/read/edit/test steps. Required controls:

- maximum wall time and steps;
- allowed paths and capabilities;
- process/resource/network budgets;
- explicit completion condition;
- idempotency and correlation identity;
- evidence bundle and concise summary;
- cancellation and child-process cleanup.

The model or harness may plan the task, but Commander enforces deterministic limits and target policy.

## File mutation transaction

```mermaid
sequenceDiagram
  participant C as Caller
  participant G as Gateway/policy
  participant F as File engine
  participant S as Snapshot store
  participant A as Audit store

  C->>G: mutation + expected hash
  G->>G: identity, capability, path, budget
  G->>F: authorized mutation
  F->>F: read and verify hash/occurrences
  F->>S: persist pre-image
  F->>F: temp write, fsync, atomic rename
  F->>A: append evidence
  A-->>F: audit id
  F-->>C: applied result + snapshot/audit ids
```

A conflict fails without changing the original. Dry-run returns a diff and creates no applied snapshot.

## Idempotency, leases and retries

- Idempotency keys must distinguish a safe replay from a conflicting request.
- Finite leases bound authority; expiration is not silently extended by a retry.
- A transport retry must not duplicate a mutation or spawn an extra process.
- Reconciliation uses stable request/job identifiers and runtime-ledger evidence.
- Verification evidence belongs to the exact operation and dependency head, not merely the same logical task.

## Restart and reconnect

The current protocol documentation states that live jobs are in memory and die with the supervisor process, while session identity may persist device-locally. Operators and clients must therefore distinguish:

- reconnect to a still-running supervisor;
- daemon restart with persisted session metadata but no live process;
- unknown/terminal job requiring reconciliation;
- durable external effect whose process is gone but applied state still needs verification.

A future persistence claim for live jobs requires explicit recovery semantics and tests; it must not be inferred from stable IDs alone.
