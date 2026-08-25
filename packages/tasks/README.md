# `@chefgroep/commander-tasks`

First-party bounded agent-task domain. It migrates the useful `chef-commander` behavior onto Commander protocol/job primitives without importing the old disk queue or Python process supervisor.

## Contract

A task caller supplies:

- `agent_type`: `cursor`, `codex`, or `cline`;
- `prompt` (max 20,000 characters);
- `cwd`;
- optional `timeout_ms` (default 15 minutes, max 24 hours).

`TaskRunner` opens a Commander session and delegates process ownership to `JobSupervisor`. The result carries stable `task_id`, device/session/job evidence and protocol result references.

## Ownership rules

- Agent command/argument shapes live here.
- Process groups, output windows, wait/cancel and session affinity stay in `packages/jobs`.
- Files/snapshots stay in `packages/files`.
- Authorization, allowed directories, secrets and execution budgets belong to `packages/policy` (CHE-166).
- HTTP/MCP/Vault/Herdr layers are adapters and must not reimplement task lifecycle.

The old Vault queue/HMAC path remains temporary until its callers use this domain through the canonical gateway.
