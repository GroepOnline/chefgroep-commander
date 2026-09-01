# AGENTS.md

## Mission

Build ChefGroep Commander into a first-party distributed execution substrate. Desktop Commander MCP is a donor/reference, not the target architecture.

## Operating mode

Work autonomously. Inspect before changing. Prefer small reviewable commits grouped by architectural concern. Keep evidence in the repository. Do not stop for minor implementation choices when the docs already define the direction.

## Hard boundaries

- Do not modify or restart the currently installed Desktop Commander service on any fleet machine during bootstrap.
- Do not add external telemetry, analytics, hosted feature flags, onboarding callbacks or vendor remote dependencies.
- Do not copy service secrets into child process environments by default.
- Do not treat `blockedCommands`/regex matching as a security boundary.
- Do not expose device daemons on public interfaces.
- Do not auto-merge upstream Desktop Commander changes.
- Preserve upstream MIT notices/provenance for copied or substantially derived code.
- Do not put raw secrets, full env dumps or large terminal blobs into audit FTS, Linear or Brain.
- Do not turn every Commander capability into a new top-level Kater tool.

## Source of truth

Read in this order:

1. `README.md`
2. `docs/ARCHITECTURE.md`
3. `docs/SECURITY.md`
4. `docs/ROADMAP.md`
5. `docs/UPSTREAM-BASELINE.md`
6. Linear project `ChefGroep Commander`, starting at CHE-161.

When implementation choices conflict with these documents, update an ADR first rather than silently changing architecture.

## Engineering priorities

1. Evidence and compatibility baseline.
2. Remove telemetry/vendor remote/headless bloat.
3. Stable versioned protocol and structured results.
4. Durable PTY/job supervision.
5. Transactional filesystem/search/snapshots.
6. Capabilities, secret isolation and Linux hardening.
7. Stateless gateway + private device routing.
8. One-call bounded task execution and ChefGroep integrations.

## Validation routing

Before probing a fleet host directly, use the repository execution contract as the source of truth: inspect the workflow, its runner labels/capabilities, and the current exact-head CI run. Host-level SSH debugging is a fallback only when that declared runner lane is unavailable or the runner itself is the failing component.

Validation evidence is SHA-scoped. After any head change, do not reuse green tests, approvals, or runtime evidence from an older commit as exact-head proof; rerun the required gates and bind the evidence to the new head SHA.

## Quality gate

Every lane should leave:

- tests for changed behavior;
- an explicit security/egress assessment when relevant;
- no unexplained external network calls;
- no zombie/orphan processes for process changes;
- no silent last-writer-wins file corruption for mutation changes;
- updated docs/ADR when a design decision changes;
- a concise PR summary with evidence and remaining risks.

## Branch/PR behavior

Use the matching Linear issue in branch/PR titles where possible. Keep main deployable/documented. Open a draft PR early for large lanes, then mark ready only when its acceptance criteria are evidenced.

Do not perform a fleet migration from a feature PR.

## Cursor Cloud specific instructions

Cloud Agent environment config lives in `.cursor/environment.json` (repo-file managed, highest precedence) with the idempotent bootstrap in `scripts/cloud-agent-install.sh`. It uses the default base image; no Dockerfile.

- Node/SQLite FTS5: the audit store (`packages/audit`) and embedded search use the `node:sqlite` FTS5 virtual table. Cursor's bundled `/exec-daemon/node` is built without FTS5, so `bare` node fails with `no such module: fts5`. The install script shims an FTS5-capable official Node (nvm) into `/usr/local/cargo/bin` (first on `PATH`, ahead of `/exec-daemon`); the default `node` must resolve there and print `v22.x` from nvm, not `/exec-daemon/node`. If a check fails with FTS5 errors, re-run `bash scripts/cloud-agent-install.sh` and confirm `command -v node` is the shim.
- Run the Node suite with the same env CI uses: `DESKTOP_COMMANDER_DISABLE_TELEMETRY=1 COMMANDER_TEST_ISOLATED=1 npm test`. Run the native engine tests with `export PATH="$HOME/.cargo/bin:$PATH"; cargo test --workspace --locked`.
- Do not export `COMMANDER_*` vars in a shell before running `npm test`: `tests/gateway/service-cli.test.mjs` inherits the ambient env, so a leaked `COMMANDER_COMMANDERD_BIN`/`COMMANDER_JOBS_DIR` flips its expected `compatibility` health assertion. The `terminals` gateway sets those inline, so it does not leak.
- Applications: the gateway (`packages/gateway/src/cli.mjs`) is a loopback-only Streamable-HTTP MCP server (ADR-0006) on `127.0.0.1:18791` (`/healthz`, `/mcp`). It fails closed unless `COMMANDER_DEVICE_ID` is set (`getLocalIdentity`), so start it with a stable id (the `terminals` entry uses `dev-cloud-$(hostname)`). Wire it to the native engine with `COMMANDER_COMMANDERD_BIN="$PWD/target/release/commanderd"` for `execution_mode: native`; without it the gateway runs the Node compatibility supervisor.
- `packages/targets` grant helpers spawn `#!/usr/bin/env node` with a sanitized PATH (`/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin`). The install script mirrors the FTS5 node into `/usr/local/bin` so those `tests/targets` cases resolve `node` (otherwise they fail `exit-127`). Branches that pin `rust-toolchain.toml` (e.g. the CI hardening lane) are materialized up front by the install script.

Compound Engineering overlay: `.compound-engineering/` (tracked `config.yaml`, gitignored `config.local.yaml`). Artifact root `.compound-engineering/artifacts/` (`solutions/`, `plans/`, YAML frontmatter `module` / `tags` / `problem_type`). Relevant when implementing or debugging in documented areas. `CONCEPTS.md` is shared domain vocabulary. Portable skills `~/.agents/skills/ce-*` and `lfg`. Project facts: `.cursor/skills/chefgroep-commander-compound-engineering`. Standing procedures: `/principle` → `principle-meta`. The native Cursor plugin is Cursor-only fallback when this overlay is absent — Pi, Codex, and Claude never enable it, never edit `.cursor/settings.json` for CE, never spawn `cursor-agent`, and never copy Cursor Task slugs (`cursor-grok-*`). Each CLI implements in-session with its own models (`work_engine_mode: off`).
