# Execution

## Purpose

Execution supports explicit device commands, subsequent job control and bounded external-agent tasks. The operation coordinator adds verification/recovery semantics for adapters that use it; these are not automatically applied to every shell command.

## Choose the contract

| Need | Contract |
| --- | --- |
| Literal executable and arguments | machine.run with executable/argv. |
| Shell syntax | Explicit shell mode and the required process.shell capability; legacy command compatibility also exists. |
| Inspect, input or cancel a job | machine.job with stable identifiers. |
| Control ownership | machine.lease for a session/job, workspace actions for a workspace. |
| Run an external coding CLI | machine.task with cursor, codex or cline. |
| Apply and verify a dependency graph | ExecutionRuntime library with effect-specific handlers. |

`packages/gateway/src/server.mjs` owns catalog and validation. Its machine.run schema exposes `wait: exit`; broader regex/idle/timeout waits in `packages/jobs/src/wait.js` are lower-level contracts, not a promise of gateway support.

## Flow

```mermaid
sequenceDiagram
    participant Caller
    participant Gateway
    participant Policy
    participant Runtime
    participant Audit
    Caller->>Gateway: Explicit device and invocation
    Gateway->>Policy: Request-scoped authorization
    Policy-->>Gateway: Effective limits
    Gateway->>Runtime: Native or configured job adapter
    Runtime-->>Gateway: Addressed bounded result
    Gateway->>Audit: Redacted execution evidence
    Gateway-->>Caller: Structured content and correlation
```

Use semantic idempotency keys for retry safety and preserve the original arguments. Retry conflicts are different from job failure. Process success is also different from semantic task completion: task status is derived from exit status, while coordinator verification calls explicit verifiers.

## Modification and evidence

Process changes need cancellation, affinity, restart and audit tests. The jobs/tasks packages contain 26 source files and 25 test-tree files before shared gateway tests; these file counts are not line coverage. Default-branch bylines contain aliases, not a measurable bus factor.

## Key source files

| File | Purpose |
| --- | --- |
| `packages/gateway/src/server.mjs` | Public execution handlers |
| `packages/jobs/src/native-runner.js` | Native result adaptation |
| `packages/tasks/src/adapters.js` | External-agent invocations |
| `packages/execution/src/runtime.js` | Async verification and recovery |

See [jobs](../packages/jobs.md), [tasks](../packages/tasks.md) and [coordinator](../packages/execution.md).
