# Tasks

## Purpose

Tasks run a bounded external agent invocation through the same job and policy infrastructure. Current built-in agent adapters are Cursor, Codex and Cline; Commander does not provide their models.

## How it works

`normalizeTaskRequest` in `packages/tasks/src/task.js` requires a supported agent, a prompt and cwd. The package default timeout is 15 minutes, its maximum is 24 hours and prompts are capped at 20,000 characters. Gateway/request policy can impose stricter limits.

`buildAgentInvocation` in `packages/tasks/src/adapters.js` creates an executable plus argument array. `TaskRunner` in `packages/tasks/src/runner.js` and `NativeTaskRunner` in `packages/tasks/src/native-runner.js` connect that invocation to supervision. The gateway exposes run/start/status/cancel actions.

Task completion is derived from process outcome: zero exit means done; other outcomes mean failed. It is not an independent proof that a natural-language goal was met. Evidence joins the resulting device, session, job, snapshot and audit identifiers.

## Security and modification

The current adapter arguments include auto-approval or sandbox-bypass modes. Safe use depends on the actual Commander authorization and deployment isolation, not the agent CLI approval UI. Do not assume the JavaScript policy helper installs kernel containment.

To support another CLI, extend the adapter allowlist and argument builder, then test normalization, cancellation and native/Node lifecycle behavior. See [policy](Packages-policy.md), [execution](Execution-Lifecycle.md) and [testing](Development-Testing.md).

## Key source files

| File | Purpose |
| --- | --- |
| `packages/tasks/src/task.js` | Request/result normalization |
| `packages/tasks/src/adapters.js` | Supported CLI argument construction |
| `packages/tasks/src/runner.js` | Node task lifecycle |
| `packages/tasks/src/native-runner.js` | Native task lifecycle |
| `tests/tasks/adapters.test.mjs` | Adapter argument regression tests |

## Scope and history

5 source files and 4 external task test files; file ratio 0.80. See [measurement limits](By-the-Numbers.md).
