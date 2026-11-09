# Execution lifecycle

Consolidated from `wiki/Execution-Lifecycle.md` and `droid-wiki/features/execution.md`.
Updated to `main@1f75f588` (v0.3.9).

## Identity and addressing

Canonical address:

```text
<device_id>/<session_id>/<job_id>
```

A session is bound to one device. A job is bound to one session and device. PID
is a local process attribute, never a cross-device route key. `machine.devices`
lists device IDs the central gateway knows about — read-only discovery, not a
reachability probe and not an implicit selection.

## Choose the contract

| Need | Contract |
| --- | --- |
| Discover known device IDs | `machine.devices` (read-only; the caller still chooses `device_id` explicitly). |
| Literal executable and arguments | `machine.run` with `executable`/`argv`. |
| Shell syntax | Explicit `execution_mode=shell` plus the `process.shell` capability; legacy `command` compatibility also exists. |
| Inspect, input or cancel a job | `machine.job` with stable identifiers. |
| Control ownership | `machine.lease` for a session/job, workspace actions for a workspace. |
| Run an external coding CLI | `machine.task` with cursor, codex or cline. |
| Provision new compute | `target.prepare` through the target fabric. |
| One bounded command in a caller-owned disposable SPACE target | `target.execute` (opt-in; requires OAuth identity and command admission). |
| Apply and verify a dependency graph | `ExecutionRuntime` library with effect-specific handlers. |

`packages/gateway/src/server.mjs` owns catalog and validation. Its `machine.run`
schema exposes `wait: exit`; broader regex/idle/timeout waits in
`packages/jobs/src/wait.js` are lower-level contracts, not a promise of gateway
support. The operation coordinator adds verification/recovery semantics for
adapters that use it; these are not automatically applied to every shell command.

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

Only `exit` is advertised on the gateway catalog today. The result contains
bounded stdout/stderr windows, absolute cursors, duration, full address,
optional local PID, changed files, snapshot and audit references.

## `machine.task`

Bounded autonomous work may perform multiple run/read/edit/test steps. Required controls:

- maximum wall time and steps;
- allowed paths and capabilities;
- process/resource/network budgets;
- explicit completion condition;
- idempotency and correlation identity;
- evidence bundle and concise summary;
- cancellation and child-process cleanup.

The model or harness may plan the task, but Commander enforces deterministic
limits and target policy. Task completion is derived from process outcome: zero
exit means done; it is not independent proof that a natural-language goal was met.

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

A conflict fails without changing the original. Dry-run returns a diff and
creates no applied snapshot.

## Idempotency, leases and retries

- Idempotency keys must distinguish a safe replay from a conflicting request.
- Finite leases bound authority; expiration is not silently extended by a retry.
- A transport retry must not duplicate a mutation or spawn an extra process.
- Reconciliation uses stable request/job identifiers and runtime-ledger evidence.
- Verification evidence belongs to the exact operation and dependency head, not merely the same logical task.
- Semantic idempotency keys preserve the original arguments; a retry-key conflict is different from a job failure.

## Restart and reconnect

The current protocol documentation states that live jobs are in memory and die
with the supervisor process, while session identity may persist device-locally.
Operators and clients must therefore distinguish:

- reconnect to a still-running supervisor;
- daemon restart with persisted session metadata but no live process;
- unknown/terminal job requiring reconciliation;
- durable external effect whose process is gone but applied state still needs verification.

A future persistence claim for live jobs requires explicit recovery semantics
and tests; it must not be inferred from stable IDs alone.

## Key source files

| File | Purpose |
| --- | --- |
| `packages/gateway/src/server.mjs` | Public execution handlers and catalog |
| `packages/jobs/src/native-runner.js` | Native result adaptation |
| `packages/jobs/src/supervisor.js` | Policy-aware Node supervision |
| `packages/tasks/src/adapters.js` | External-agent invocations |
| `packages/execution/src/runtime.js` | Async verification and recovery |
| `crates/commanderd/src/main.rs` | Native mode dispatch (`run-json` accepts `wait=exit` only) |

## Read next

- [API](API.md) — tool catalog and transport framing.
- [Jobs](Packages-jobs.md), [tasks](Packages-tasks.md), [coordinator](Packages-execution.md).
- [Feature: snapshots and search](Feature-Snapshots-and-Search.md).
