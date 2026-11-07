# AGENTS.md

## Mission

Build ChefGroep Commander into a first-party distributed execution substrate. Desktop Commander MCP is a donor/reference, not the target architecture.

## Operating mode

On Joep's workspace the checkout is `/home/joep/Code/GroepOnline/chefgroep-commander/repo`;
derive the product Git root with `git rev-parse --show-toplevel` instead of assuming a
prefix, because cloud/fleet checkouts differ. Registered linked worktrees live beside it
under `../worktrees/chefgroep-commander/`; never nest worktrees inside the product
checkout. Installed releases, configuration and runtime state stay in their XDG
locations, not in this source checkout. See `docs/WORKSPACE.md` for ownership and
recovery. Do not create another wrapper Git repository or a recursive `repo -> .` symlink.

Laptop `joep` is an operator/editor client: no Rust/Zig builds, Docker runtime,
or new persistent services. Run native builds and container tasks on the approved
fleet/CI lane. Rust commands below describe cloud/fleet validation only.

Work autonomously. Inspect before changing. Prefer small reviewable commits grouped by architectural concern. Keep evidence in the repository. Do not stop for minor implementation choices when the docs already define the direction.

## Commands

Runtime: Node >=22.22.1 with `node:sqlite` FTS5, Rust 1.98.0 (`rust-toolchain.toml`).
Native Rust/container tasks run on the fleet/CI lane, not the laptop.

- Install: `npm ci --ignore-scripts --no-audit --no-fund`. The Cloudflare Worker is a
  separate tree: `npm ci --prefix packages/mcp-cloudflare --ignore-scripts --no-audit --no-fund`.
- Lint: `npm run lint` runs `node --check` over an explicit first-party file list.
  Add new entrypoints to that list in `package.json`, or they are not linted.
- Full Node gates: `COMMANDER_TEST_ISOLATED=1 DESKTOP_COMMANDER_DISABLE_TELEMETRY=1 npm test`.
- One suite: `npm run test:gateway` (also `test:jobs`, `test:files`, `test:egress`,
  `test:protocol`, `test:graph`, `test:audit`, `test:policy`, `test:tasks`, `test:execution`,
  `test:targets`, `test:deploy`, `test:ingress`, `test:release`, `test:evidence`,
  `test:provenance`, `test:golden`, `test:skills`, `test:app`).
- One file: `node --test --test-reporter spec tests/gateway/<file>.test.mjs`, or the
  path-validating wrapper `node scripts/local-verify.mjs tests/<suite>/<file>.test.mjs`.
- Rust gates: `cargo test --workspace --locked`, `cargo fmt --all -- --check`,
  `cargo clippy --workspace --all-targets --locked -- -D warnings`.
- Convergence plus standalone boundary: `npm run check:convergence`.
- After source, agent-config or workflow edits: `node scripts/generate-agent-graph.mjs`,
  then `node scripts/generate-agent-graph.mjs --check`.
- Version SSOT guard: `node scripts/check-version-sync.mjs`.
- Cloud Agent: `bash scripts/cloud-agent-install.sh`, then `npm run doctor:cloud-agent`.
- Local gateway: `node packages/gateway/src/cli.mjs` with `COMMANDER_HOST=127.0.0.1`,
  `COMMANDER_PORT`, `COMMANDER_DEVICE_ID`, `COMMANDER_JOBS_DIR`,
  `COMMANDER_COMMANDERD_BIN`, `COMMANDER_CWD`. Health is `/healthz`, MCP is `POST /mcp`.
  The bind stays loopback-only; `127.0.0.1:18791` is the shared Cloud terminal.

## Architecture

MCP is a facade; the execution substrate is the product. Core packages must boot, test
and execute without ChefFactory, Brain, ChefShare, Kater or Herdr present.

    client/harness -> mcp-compat (stdio) | gateway (HTTP) -> target contract
                                                        -> commanderd (+ bounded task)
                                                        -> Daytona (optional provider)

- `packages/gateway` — stateless control plane: authorization, principal-to-capability
  resolution, device/route resolution, request policy, MCP/HTTP adapters. It owns no
  shell or process state. With OAuth configured it is also the MCP resource server.
- `packages/mcp-compat` — transitional stdio adapter derived from Desktop Commander
  0.2.47 (MIT). It speaks the internal protocol; it is not the target runtime.
- `crates/commanderd` + `crates/protocol` — per-device daemon: PTY/jobs, filesystem,
  search, snapshots, local enforcement, audit. Native search is Rust, not ripgrep.
- `packages/protocol`, `packages/jobs`, `packages/files`, `packages/policy`,
  `packages/tasks` — addressing, durable session/job supervision, transactional
  files and snapshots, capabilities/budgets, bounded task domain.
- `packages/execution`, `packages/execution-workspace`, `packages/audit`,
  `packages/evidence`, `packages/screen` — applied-vs-verified coordinator,
  hash-chained audit, evidence, trusted capture.
- `packages/graph` — serverless control spine. The gateway hosts it in-process;
  a loopback Worker can host the same walk and stop before `commanderd`.
  An allowlist of source-graph node ids may be visited as control steps;
  the rest of `docs/graph/agent-graph.json` stays non-authoritative.
- `packages/targets`, `packages/ingress*`, `packages/operator-web`,
  `packages/mcp-cloudflare`, `packages/plugin` — provider fabric, optional ingress
  adapters, operator surface, Workers contract surface, shipped first-party skills.

Durable identity is `device_id/session_id/job_id`; PID is local only. Never add implicit
default-host routing, and never reroute an explicit `device_id` request to another host
or provider. `main` is the source authority, but published releases, live fleet
evidence and vendor retirement are separate, SHA-scoped states. Detail lives in
`docs/ARCHITECTURE.md`, `docs/OPERATING-MODEL.md` and `docs/WORKSPACE.md`.

## Execution latches

Before any write, rebase, push, runner change, or remote-host operation, establish the
current execution identity from live state. Record `hostname`, `realpath "$PWD"`,
`git rev-parse --show-toplevel`, current branch, `HEAD`, and `origin`. Paths from a
handoff are evidence, not machine identity. Never infer that an SSH target is remote
because it has a familiar name; refuse an SSH hop to the current hostname.

For a PR mutation, resolve the PR again immediately before the mutation and latch its
`state`, `headRefName`, and head OID. The checked-out branch and remote head must match
that live PR. Do not rebase, force-push, or otherwise rewrite a branch that belongs
only to a closed or superseded PR unless the task explicitly names that historical
branch. After any rewritten push, fetch the PR again and record the new exact head.
For rebase/force-push, carry the live proof into the command as
CHEFGROEP_PR_LATCH='<pr>:<headRefName>:<headOid>'; the global Droid hook verifies
the checked-out branch and origin/<branch> locally (workstation-local hook, not
committed in this repo — unenforced where the hook is absent). Use
CHEFGROEP_NONPR_REWRITE=1 only for an explicitly non-PR rewrite.

Treat command timeout or cancellation as `UNKNOWN`, never as proof that a Git command
failed or succeeded. `git commit` and `git push` may run repository hooks and full test
suites; run them with a long/background execution path when needed, then inspect
`HEAD`, index/worktree state, remote ref, and CI before retrying.

Before starting a runner supervisor, container, daemon, or other long-lived process,
check for an existing owner by stable process/container/service identity. Do not start
a second supervisor for the same runner/container name. After interrupted process
work, inspect live PIDs/containers first; clean up only processes proven to belong to
this task. A session must not finish with an in-progress rebase/merge/cherry-pick or
an unexplained duplicate supervisor.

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

Use `merge-gate` SUCCESS plus a substantive code/security review of the same
PR-head commit OID as the `exact-head latch` (see `CONCEPTS.md`). Droid may provide
that review; a separate GitHub APPROVE is not required unless enforced by the
repository's actual protection rules. Record the reviewed SHA, findings and
validation. Do not manufacture independent approval. Failed or unknown required
checks and unresolved release-blocking defects still prohibit landing.
Combined commit status and GraphQL `reviewDecision` are not the latch.

## Agent skills

### Issue tracker

GitHub Issues is the repository tracker. Use `gh` from this clone, preserve the existing label vocabulary, and read `docs/agents/issue-tracker.md` before tracker automation.

### Domain docs

Commander is multi-package and may contain multiple domain contexts. Read relevant `CONTEXT-MAP.md` / `CONTEXT.md` files when present plus applicable system ADRs; missing context files are not a setup error. See `docs/agents/domain.md`.

### Coverage arena

Coverage/same-brief overlay: `.cursor/skills/chefgroep-arena/` (seed for later ChefGroep skills plugin; see `PROMOTION.md`). Trigger: `/arena`, `/chefgroep-arena`, `verschillende cases`.

### Live gateway proof

`.cursor/skills/verify-chefgroep-commander/` drives loopback `/healthz` and `POST /mcp`. Never kill `127.0.0.1:18791` by name.

### Root test glob

Root `npm test` uses an enumerated glob; extra `npm test -- path` args
append to the last `&&` command and do not narrow it. Focused iteration:
`node --test --test-reporter spec <file>`. The egress suite restores
`docs/audit/egress-scan.json` after scanning. Never `git add -u` after the
suite.

## Source-derived agent graph

Read `wiki/Agent-Graph.md` for declared clients, MCP tools, agent skills, CI and direct-source test relationships; use `docs/graph/agent-graph.json` for machine traversal and `docs/graph/agent-graph.html` for offline interactive exploration. Source/config declarations are not live session evidence. After edits to sources, agent config or workflows, regenerate with `node scripts/generate-agent-graph.mjs` and verify with `--check`. The pre-commit hook generates and stages only known graph outputs; CI rejects drift. Do not fabricate runtime or agent ownership links absent source/evidence. See `docs/graph/README.md`.

## Quality gate

Every lane should leave:

- tests for changed behavior;
- an explicit security/egress assessment when relevant;
- no unexplained external network calls;
- no zombie/orphan processes for process changes;
- no silent last-writer-wins file corruption for mutation changes;
- updated docs/ADR when a design decision changes;
- a concise PR summary with evidence and remaining risks.

## CI failure discipline

- Never bypass hooks (`--no-verify`) and never skip, delete or weaken a test to
  turn CI green. A hook that fails for environmental reasons (for example jq older
  than 1.7, which `tests/ci/bc-publisher-routing.test.mjs` requires) is fixed in
  the environment or install script, not bypassed.
- Before pushing, run the local equivalents of the classes that fail most:
  `node scripts/generate-agent-graph.mjs --check`,
  `node scripts/check-version-sync.mjs`, `npm run lint` and the focused suite via
  `node scripts/local-verify.mjs`. Agent-graph drift returns after rebases and
  hand edits; regenerate after every rebase.
- A recurring failure class is the same CI job and failing step twice. Record it
  as a solution under `.compound-engineering/artifacts/solutions/`
  (`problem_type: ci-failure`) and extend the local preflight in the PR that fixes
  it. `merge-gate` is the rollup, never the class.
- No long-lived personal access tokens in workflows, scripts or host
  configuration. Use a GitHub App installation token or OIDC; a temporary PAT
  needs an owner, an expiry and a removal issue.

## Branch/PR behavior

Use the matching Linear issue in branch/PR titles where possible. Keep main deployable/documented. Open a draft PR early for large lanes, then mark ready only when its acceptance criteria are evidenced.

Do not perform a fleet migration from a feature PR.

## Cursor Cloud specific instructions

The repo-managed environment is `.cursor/environment.json` (highest precedence). `scripts/cloud-agent-install.sh` is the idempotent Build bootstrap and `npm run doctor:cloud-agent` is the fail-closed runtime check. Detailed lifecycle, invariants, and recovery steps live in `docs/CLOUD_AGENT.md`.

- Use the Node 22 shim prepared by the install script. Both the ambient PATH and the sanitized `packages/targets` helper PATH must resolve a Node 22.22.1+ build with `node:sqlite` FTS5; `/exec-daemon/node` is not acceptable.
- Per-boot `start` reconciles Cursor image Git LFS filters (`scripts/cloud-agent-install.sh --git-filters-only`) then runs the doctor with `/usr/local/cargo/bin` first so a snapshot boot fails closed if Node, FTS5, `commanderd`, or executable Git filters drifted.
- Canonical gates: `npm run lint`, `COMMANDER_TEST_ISOLATED=1 DESKTOP_COMMANDER_DISABLE_TELEMETRY=1 npm test`, and `cargo test --workspace --locked`. Do not waive the search timeout test as machine-speed noise; the Cloud-specific version is deterministic.
- Do not export `COMMANDER_*` vars before the Node suite. Gateway service tests inherit ambient env. `.cursor/environment.json` sets gateway-only values inline so they do not leak into test shells.
- The shared `commander-gateway` terminal must stay loopback-only on `127.0.0.1:18791`. Launch it with `bash scripts/cloud-agent-gateway.sh` (not an inline `environment.json` command) so an empty `COMMANDER_MCP_TOKEN` cannot be pre-expanded into a zero-byte bearer file.
- Branches with `rust-toolchain.toml` are supported: the install materializes the pinned toolchain before building. If dependencies/toolchains change on a feature branch, rerun `bash scripts/cloud-agent-install.sh` before verification.
- Project MCP registration in `.cursor/mcp.json` is first-party-only: `chefgroep-commander` over the loopback Streamable-HTTP gateway. Vendor donor/hosted Desktop Commander surfaces must not be committed as project MCP dependencies; comparison tools belong outside repo-managed desired state and can never be required for Commander operation. `mcpServerAllowlist` remains unset because it is a restrictive filter, not additive registration. Gateway MCP auth is opt-in via the `COMMANDER_MCP_TOKEN` environment secret; keep tokens out of git. See `docs/CLOUD_AGENT.md`.

Compound Engineering overlay: `.compound-engineering/` (tracked `config.yaml`, gitignored `config.local.yaml`). Artifact root `.compound-engineering/artifacts/` (`solutions/`, `plans/`, YAML frontmatter `module` / `tags` / `problem_type`). Relevant when implementing or debugging in documented areas. `CONCEPTS.md` is shared domain vocabulary. Portable skills `~/.agents/skills/ce-*` and `lfg`. Project facts: `.cursor/skills/chefgroep-commander-compound-engineering`. Standing procedures: `/principle` → `principle-meta`. The native Cursor plugin is Cursor-only fallback when this overlay is absent — Pi, Codex, and Claude never enable it, never edit `.cursor/settings.json` for CE, never spawn `cursor-agent`, and never copy Cursor Task slugs (`cursor-grok-*`). Each CLI implements in-session with its own models (`work_engine_mode: off`).
