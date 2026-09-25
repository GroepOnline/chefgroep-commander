# Commander convergence

Commander already existed in several generations. This repository is the canonical core for Commander-backed execution; convergence migrates capabilities instead of rebuilding them.

## Current sources

| Source | Keep | Move here | Delete after migration |
| --- | --- | --- | --- |
| `GroepOnline/chefgroep-vault` `chef-commander` | Vault UI/API adapter until callers migrate | Cursor/Codex/Cline task semantics | disk queue, host runner, HMAC queue protocol |
| ChefFactory `deploy/desktop-commander` | fleet install/doctor/canary patterns | first-party daemon deployment once ready | vendor OAuth/pairing path |
| Herdr `chatgpt-bridge` | Herdr-specific tools and independent PTY/ACP routes | Commander-backed calls use Commander identity/policy/transport contracts | duplicated Commander execution tools only after explicit caller migration |
| Desktop Commander 0.2.47 donor | provenance/golden behavior | nothing new | production vendor runtime after canary |

The pinned legacy capability contract is `docs/convergence/legacy-chef-commander.json` and is checked by `scripts/convergence-contract.mjs`.

## Ownership

- `packages/protocol`: stable device/session/job/result addressing.
- `packages/jobs`: process groups, bounded output, wait/cancel and session affinity.
- `packages/files`: transactional files and snapshots.
- `packages/policy` (CHE-166): principal capabilities, clean env, secret grants and execution budgets.
- `packages/tasks`: bounded agent-task domain and agent invocation adapters.
- gateway/MCP layers: transport only; they do not own task state or process lifecycle.

## First migrated slice

`packages/tasks` now owns the existing Cursor, Codex and Cline invocation contract. `TaskRunner` opens one Commander session and delegates execution to `JobSupervisor`; it does not create another queue or process supervisor.

This preserves the useful `chef-commander` product behavior while removing its duplicate runtime ownership.

## Migration order

1. Land CHE-166 policy and stack/rebase the task slice onto it.
2. Expose `machine.task` through the existing gateway using `TaskRunner`.
3. Point the Vault Commander API at `machine.task`; dual-read old results only during the migration window.
4. Move cancel/status to Commander job/task IDs and remove the Vault disk queue + Python runner.
5. Reuse ChefFactory doctor/install/canary mechanics for first-party `commanderd` rollout.
6. Route Herdr requests that explicitly select Commander through its gateway identity/policy layer. Preserve independent Herdr PTY and ACP execution; this migration does not mandate Commander for Herdr, CI or native capabilities.
7. Run side-by-side canary and rollback drill; then remove vendor Desktop Commander from fleet.

Do not keep two internal Commander task APIs after their callers have migrated. Temporary compatibility belongs at adapters, not in the task domain.

Commander is an optional capability. Its absence or failure does not disable independently owned routes or permit automatic side-effect rerouting. The [route contract](OPTIONAL-EXECUTION-ROUTES.md) defines the boundary.
