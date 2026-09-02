# Commander convergence

Commander already existed in several generations. This repository is the canonical execution core; convergence migrates capabilities instead of rebuilding them.

## Current sources

| Source                                         | Keep                                       | Move here                                  | Delete after migration                       |
| ---------------------------------------------- | ------------------------------------------ | ------------------------------------------ | -------------------------------------------- |
| `GroepOnline/chefgroep-vault` `chef-commander` | Vault UI/API adapter until callers migrate | Cursor/Codex/Cline task semantics          | disk queue, host runner, HMAC queue protocol |
| ChefFactory `deploy/desktop-commander`         | fleet install/doctor/canary patterns       | first-party daemon deployment once ready   | vendor OAuth/pairing path                    |
| Herdr `chatgpt-bridge`                         | Herdr-specific tools                       | shared identity/policy/transport contracts | overlapping machine execution tools          |
| Desktop Commander 0.2.47 donor                 | provenance/golden behavior                 | nothing new                                | production vendor runtime after canary       |

The pinned legacy capability contract is `docs/convergence/legacy-chef-commander.json` and is checked by `scripts/convergence-contract.mjs`.

## Ownership

- `packages/protocol`: stable device/session/job/result addressing.
- `packages/jobs`: process groups, bounded output, wait/cancel and session affinity.
- `packages/files`: transactional files and snapshots.
- `packages/policy` (CHE-166): principal capabilities, clean env, secret grants and execution budgets.
- `packages/tasks`: bounded agent-task domain and agent invocation adapters.
- gateway/MCP layers: transport only; they do not own task state or process lifecycle.

## Cross-repository operating boundaries

Repository-local instructions remain authoritative. Run Commander commands in
this repository and ChefFactory commands in ChefFactory; do not substitute one
repository's bootstrap, CI script, named merge gate, or model configuration for
the other's.

- **Runtime ownership:** Commander owns the first-party daemon, protocol,
  gateway, and their deployment surface. ChefFactory contributes proven
  install, doctor, and canary patterns. Reusing a pattern does not authorize an
  incidental edit, activation, or service change in the other repository.
- **Validation:** Commander Rust changes require the approved Rust runner and
  `cargo test --workspace --locked`. ChefFactory's no-local-Rust/Zig rule is
  ChefFactory-scoped. Node and repository-specific gates still run in their
  owning repository.
- **Vendor lifecycle:** keep the production Desktop Commander service untouched
  during side-by-side canary work. Package tests and build artifacts are not
  rollout evidence; native execution, persistence, rollback, and canary gates
  in `docs/CANARY.md` must be proven separately.
- **Merge evidence:** use the owning repository's exact-head checks, identity,
  independent-review, and severity gates. ChefFactory's named `merge-gate`
  must not be assumed to govern Commander, and neither repository is
  merge-ready merely because the other's checks passed.
- **Shared safety:** never persist secrets, perform autonomous OAuth, or change
  daemons/services incidentally. Host inventories and UDO-plane exclusions
  remain ChefFactory-specific unless a Commander contract explicitly adopts
  them.
- **Compound Engineering:** both repositories use their tracked CE overlays and
  keep durable CE output under each configured `.compound-engineering/artifacts`
  root. Managed scratch/state resolves through `ce-runtime`; pstack and Cursor
  model slugs are not portable repository configuration.

## First migrated slice

`packages/tasks` now owns the existing Cursor, Codex and Cline invocation contract. `TaskRunner` opens one Commander session and delegates execution to `JobSupervisor`; it does not create another queue or process supervisor.

This preserves the useful `chef-commander` product behavior while removing its duplicate runtime ownership.

## Migration order

1. Land CHE-166 policy and stack/rebase the task slice onto it.
2. Expose `machine.task` through the existing gateway using `TaskRunner`.
3. Point the Vault Commander API at `machine.task`; dual-read old results only during the migration window.
4. Move cancel/status to Commander job/task IDs and remove the Vault disk queue + Python runner.
5. Reuse ChefFactory doctor/install/canary mechanics for first-party `commanderd` rollout.
6. Route Herdr through the same gateway identity/policy layer and retain only Herdr-specific tools.
7. Run side-by-side canary and rollback drill; then remove vendor Desktop Commander from fleet.

Do not keep two internal task APIs after callers have migrated. Temporary compatibility belongs at adapters, not in the task domain.
