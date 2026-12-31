# Cursor Cloud Agent environment

ChefGroep Commander uses a repo-managed Cursor Cloud environment. `.cursor/environment.json` is the source of truth; do not depend on a dashboard-only install command for repository behavior.

## Lifecycle

Cursor creates a Build from the repository configuration and runs `bash scripts/cloud-agent-install.sh`. The install is idempotent and prepares disk state only: Node dependencies, the Rust toolchain/dependencies, the release `commanderd` binary, while repository Git config must remain free of executable clean/process filters. Builds do not re-run `install` on later boots. At agent runtime, Cursor runs `start` (validate repository Git filters, then the doctor, fail-closed, with `/usr/local/cargo/bin` first) and then starts the configured `commander-gateway` terminal in shared tmux.

Feature branches that change dependencies or `rust-toolchain.toml` should rerun the install script before verification. A failed install must fail the Build rather than snapshotting a partially usable environment.

## Required invariants

1. The default agent Node is Node 22.22.1+ and supports SQLite FTS5 through `node:sqlite`.
2. Workload-grant helpers launched by `packages/targets` resolve the same Node 22.22.1+ runtime with FTS5, without requiring a shared system Node shim.
3. `npm ci` has completed from the committed lockfile.
4. `cargo metadata --locked` succeeds with the branch-selected toolchain.
5. `target/release/commanderd` exists and is executable after install.
6. The gateway binds only to `127.0.0.1:18791` and receives a stable per-VM `COMMANDER_DEVICE_ID`.
7. The gateway points to the native Rust binary, so `/healthz` reports `execution_mode: native`.
8. Repository/worktree Git config has no `filter.*.clean` / `filter.*.process` keys. System/global Git LFS filters are host configuration and are not cleared by cloud setup.

`scripts/cloud-agent-doctor.mjs` enforces these invariants. The install runs it with `--build` as its final gate. `.cursor/environment.json` `start` validates repository Git filters and runs the same doctor on every boot.

Cursor's environment-info tool may report `environmentJsonPath: null` even when `source` is `Repository` and `recordedVia` is `REPO_FILE_OBSERVED`. Treat the committed `.cursor/environment.json` as authoritative. Do not copy install/start/terminals into a dashboard-only override.

## ChefGroep skills and plugins

`install` also:

1. Copies portable Compound Engineering skills (`ce-*`, `lfg`) into `~/.agents/skills` from a pinned EveryInc plugin commit. The native Cursor `compound-engineering` plugin stays **disabled** in `.cursor/settings.json` while `.compound-engineering/` exists.
2. Runs `scripts/sync-chefgroep-skills.sh` when `CHEFGROEP_SKILLS_REPO` or `CHEFGROEP_SKILLS_GIT_URL` is set. Without that secret the script exits 0 and skips. Put the private meta-skills repo on the environment `repositoryDependencies` list so the generated GitHub token can clone it. Generated trees stay gitignored under `.cursor/plugins/chefgroep-skills/`.

Commander-local skill seeds live in `.cursor/skills/` (`chefgroep-arena`, `verify-chefgroep-commander`, plus the Compound Engineering satellite). `chefgroep-arena` is the copy source for the meta-skills plugin; see `.cursor/skills/chefgroep-arena/PROMOTION.md`. `verify-chefgroep-commander` stays repo-local (loopback `/healthz` + `POST /mcp`).

Project plugin SSOT: native CE plugin off; `chefgroep-identity@chefgroep-operators` enabled. Team marketplace plugins beyond that are account-level, not committed.

## Commands

Bootstrap or repair the environment:

```bash
bash scripts/cloud-agent-install.sh
```

Verify the prepared Cloud Agent runtime:

```bash
npm run doctor:cloud-agent
```

Run the canonical Node and Rust gates:

```bash
npm run lint
COMMANDER_TEST_ISOLATED=1 DESKTOP_COMMANDER_DISABLE_TELEMETRY=1 npm test
cargo test --workspace --locked
```

Do not export `COMMANDER_*` variables globally before `npm test`. Gateway service tests inherit ambient variables; the runtime terminal sets gateway-only values inline to avoid contaminating test shells.

## Node and FTS5

Cursor's `/exec-daemon/node` may not include SQLite FTS5. The install therefore selects an official Node 22 build, links it into the repo-scoped lane `~/.local/share/chefgroep-commander/node22-bin`, and uses that lane for the install process. On Cursor's single-repo image it also mirrors the lane into `/usr/local/cargo/bin` because `.cursor/environment.json` puts that directory first during every boot. It does not mirror Node into `/usr/local/bin` or rewrite shared versioned toolchains; multi-repo cloud images can contain repositories that require another Node major.

`packages/targets` prepends `dirname(process.execPath)` to the fixed system PATH used for workload-grant helpers. Helpers with `#!/usr/bin/env node` therefore resolve the exact runtime that launched Commander, while the user-managed ambient PATH stays scrubbed.

The install deliberately targets the Commander-supported Node 22 line instead of `--lts`. The compatibility authority is currently **>=22.22.1 plus an explicit SQLite FTS5 probe**; a version string alone is not sufficient. This keeps Cloud Agents aligned with the CI/runtime contract even if another Node build lacks the required SQLite features.

A missing or non-FTS5 Node on the agent or helper runtime path is a hard failure. Do not downgrade it to a warning; `packages/audit`, embedded search, and target grant helpers depend on this behavior.

## Native gateway

`.cursor/environment.json` starts the first-party Streamable-HTTP MCP gateway via `bash scripts/cloud-agent-gateway.sh` (not an inline command) with:

- `COMMANDER_HOST=127.0.0.1`
- `COMMANDER_PORT=18791`
- `COMMANDER_DEVICE_ID=dev-cloud-$(hostname)`
- `COMMANDER_COMMANDERD_BIN=$PWD/target/release/commanderd`
- `COMMANDER_JOBS_DIR=$HOME/.commander/jobs`

Health: `http://127.0.0.1:18791/healthz`

MCP: `http://127.0.0.1:18791/mcp`

If health reports compatibility mode, rerun the install and then the doctor; do not accept a missing native binary as normal Cloud behavior.

## MCP servers

`.cursor/mcp.json` registers the project MCP servers (additive; it does not replace team/user policy). `.cursor/environment.json` intentionally leaves `mcpServerAllowlist` unset so the environment inherits the team/user MCP policy instead of filtering it down — a non-empty allowlist is a restrictive filter, not an additive registration.

> Verified caveat: a Cloud Agent does **not** auto-load project `.cursor/mcp.json` into its tool namespaces (checked on a fresh Build: none of the servers below appeared as agent namespaces). `.cursor/mcp.json` is the committed source of truth for IDE/desktop Cursor. To expose these servers to **Cloud Agents**, register them in the dashboard (Team MCP under Integrations & MCP, or personal MCP at cursor.com/agents) using the same definitions and secrets. `mcpServerAllowlist` is only a policy gate; it does not register servers.

Registered project server:

- `chefgroep-commander` — the first-party gateway over Streamable HTTP at `http://127.0.0.1:18791/mcp`, with `Authorization: Bearer ${env:COMMANDER_MCP_TOKEN}`. This is the intended in-VM/IDE surface. Note: a `127.0.0.1` HTTP MCP URL is reached from Cursor's backend, not the VM loopback, so remote (non-IDE) consumers must front the gateway with an approved ingress adapter (ADR-0007: OpenAI Secure MCP Tunnel / Cloudflare / direct HTTP) rather than the loopback URL.

`packages/mcp-cloudflare` is a separate Worker for local contract facts at `http://127.0.0.1:8788/mcp`. Contract tools stay authless. `local_action` remains disabled even with ChefGroep Auth (Authentik OIDC) and execute scope; this package starts no executor. Do not register it in `.cursor/mcp.json` in place of `chefgroep-commander`, and do not `wrangler deploy` it from Cloud Agent setup.

Vendor Desktop Commander donor/hosted MCP surfaces are intentionally **not** part of repo-managed project desired state. They may be used externally for bounded parity research where policy permits, but Commander operation, Cloud-Agent setup and release/cutover evidence must not depend on them. This preserves CHE-196 vendor-independence and avoids an unpinned `@latest` project dependency.

### MCP auth

The gateway runs loopback-open by default. When a `COMMANDER_MCP_TOKEN` environment secret is present (at least 24 characters, no whitespace), `scripts/cloud-agent-gateway.sh` writes it to `$HOME/.commander/gateway.token` (mode 600) and sets `COMMANDER_BEARER_TOKEN_FILE`. The launcher uses `printenv` so Cursor cannot pre-expand an empty secret in `environment.json` into `if [ -n ]; then` (true in bash) and crash the gateway with `AUTH_CONFIG_ERROR`. Provide `COMMANDER_MCP_TOKEN` via Cursor environment secrets — never in git.

## Change checklist

When changing the Cloud Agent environment:

1. Keep `.cursor/environment.json` repo-managed and loopback-only.
2. Keep `start` as repository Git-filter validation plus the per-boot doctor (cargo PATH prefix + `--build`); do not move the gateway into `start`.
3. Keep `scripts/cloud-agent-install.sh` idempotent and non-interactive.
4. Add or update a test in `tests/ci/cloud-agent-environment.test.mjs` before changing an invariant.
5. Run the doctor after the release build.
6. Run the canonical Node and Rust gates and a real gateway health/MCP smoke on a fresh Cloud Agent Build.
7. Record the exact branch head and Build identifier in the PR evidence.

## Security boundary

The environment does not place secrets in git or in terminal commands. Runtime secrets, if ever required, belong in Cursor's environment secret mechanism. The gateway remains loopback-only. Build-time dependency/toolchain downloads must come from the repository lockfiles or official Node/Rust distribution paths already required by the bootstrap.
