# ChefGroep Commander

> Repository `main` and its exact-head GitHub checks establish source state. GitHub Issues track outstanding acceptance. Published releases and live fleet evidence establish separate artifact and runtime states. The [foundation reconciliation](docs/FOUNDATION.md) maps recovered work to its owning implementation and tests.

ChefGroep Commander is a private, first-party distributed execution substrate for secure local and remote machine control. It starts from the workflows proven by Desktop Commander MCP, but is intentionally designed to outgrow the upstream implementation rather than remain a cosmetic privacy fork.

![Commander architecture: clients, gateway, execution targets and source graph](docs/diagrams/chefgroep-commander-architecture.svg)

<details>
<summary>Text description of the architecture diagram</summary>

Clients such as ChatGPT and Codex reach the gateway over MCP HTTP or a stdio adapter. The operator web UI and the ChatGPT Site are separate entry points. The gateway checks the caller’s permissions and selected device before routing work. The eight machine tools shown are `machine.devices`, `machine.run`, `machine.job`, `machine.lease`, `machine.task`, `machine.service`, `machine.workspace` and `machine.screenshot`. Configured gateways can advertise additional target tools.

The Rust `commanderd` daemon owns execution on an enrolled machine. Disposable targets have a separate provider, expiry and cleanup path. The audit and evidence packages record outcomes; a source diagram alone does not establish a deployed version or a successful job.

The diagram’s December 8 source snapshot has 300 nodes and 303 edges across 178 source files and 229 test files. The [generated graph](wiki/Agent-Graph.md) and [code map](wiki/Code-Graph.md) track the current tree. CI checks the generated files for drift.

</details>

## Product direction and user experience

- **[Complete product vision](docs/PRODUCT-VISION.md):** north star, target users, execution architecture, trust boundaries, feature families, distribution and commercial hypotheses.
- **[Control Center experience](docs/PRODUCT-EXPERIENCE.md):** operator screens, mobile experience, ChatGPT App, GUI consent, failure states and golden user journeys.
- **[Product delivery and evidence gates](docs/PRODUCT-DELIVERY.md):** milestones, acceptance criteria, critical path, existing PR dependencies and test matrix.
- **[Grant-ready public demo contract](docs/PUBLIC-PRODUCT-DEMO-GRANT.md):** optional narrow isolated product demo; domain registration and external deployment deliberately deferred.

These are product-direction documents. [STRATEGY.md](STRATEGY.md) remains the near-term priority owner; architecture/security/ADR/release/canary contracts remain binding. Roadmap items are not evidence of deployed features.

## Start here: choose the right workflow

| What you want                               | Canonical starting point                                                                                                     | Acceptance proof                                             |
| ------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Inspect or execute on an enrolled device    | [Operator alpha](docs/ALPHA-DELIVERY.md) + [Operating model](docs/OPERATING-MODEL.md)                                        | Explicit device, policy denial tests and on-target result    |
| ChatGPT App connector                       | [docs/CHATGPT-APP.md](docs/CHATGPT-APP.md) + [client E2E checklist](docs/COMMANDER-OPERATIONS.md#5-client-acceptance-ladder) | Real OAuth/discovery/action/revoke from the intended client  |
| Gemini WebApp & Antigravity (AGY)           | [docs/CLIENTS-GEMINI-AGY.md](docs/CLIENTS-GEMINI-AGY.md)                                                                     | SEP-1865 MCP Apps & multi-client compatibility (`#559`)      |
| Deploy managed gateway on Cloud Run         | [docs/GCLOUD-CLOUD-RUN.md](docs/GCLOUD-CLOUD-RUN.md)                                                                         | Fail-closed container bind, manifest & health probe (`#560`) |
| See fleet health, jobs and release identity | [Fleet visibility](docs/FLEET-VISIBILITY.md) + [Product Experience](docs/PRODUCT-EXPERIENCE.md)                              | Source/digest and honest offline/unknown states              |
| Provision a disposable sandbox              | [Target model](docs/OPERATING-MODEL.md) + [public demo gates](docs/PUBLIC-PRODUCT-DEMO-GRANT.md)                             | Real provider/owner/TTL/command/cleanup receipt              |
| Perform consent-bound GUI actions           | [Computer capability](docs/PRODUCT-EXPERIENCE.md#6-the-computer-surface)                                                     | Real desktop window/snapshot plus explicit approval          |
| Ship a release or replace the vendor        | [Release](docs/RELEASE.md), [canary](docs/CANARY.md) and [migration](docs/MIGRATION.md)                                      | Exact installed/running artifact, canary and rollback        |

The **[Documentation map](docs/COMMANDER-DOCS-INDEX.md)** organizes the architecture, source contracts, operator procedures and product plans. [Commander Operations](docs/COMMANDER-OPERATIONS.md) has tested local commands and the evidence ladder. [Product Vision](docs/PRODUCT-VISION.md) describes the future direction, not a currently shipped SaaS.

## Verify source before claiming runtime

Run in a verified Commander source root on an approved host (never use a guessed checkout path):

```sh
git rev-parse --show-toplevel
git status --short --branch
npm run lint
npm run test:gateway
npm run test:targets
npm run check:convergence
```

For one changed test file, use `node scripts/local-verify.mjs tests/<suite>/<file>.test.mjs`. Tests that commit inside a temporary Git repository must set `maintenance.auto=false` in that fixture: otherwise detached auto maintenance (Git 2.47+) can still be writing when cleanup runs, which shows up as `ENOTEMPTY` in CI ([solution note](.compound-engineering/artifacts/solutions/ci/git-auto-maintenance-races-fixture-cleanup.md)).

The complete suite is `npm test`; native Rust acceptance is `cargo test --workspace --locked` on approved CI/fleet. Build success is not an installed source/digest match, and health metadata is not a complete ChatGPT-web acceptance. See [Operations](docs/COMMANDER-OPERATIONS.md).

### Local gateway smoke check

After installing the Node dependencies, run `npm run smoke:e2e`. It starts a temporary loopback gateway, checks `/healthz`, initializes an MCP session, discovers tools, lists jobs with `machine.job` and closes the session. It does not execute a command or inspect a workspace. A `degraded` local runtime can still pass this check without a native daemon; this is not fleet acceptance.

For a long-running loopback gateway use `npm run dev` and, from another terminal, `npm run health`. To connect an MCP client, set the same private `COMMANDER_MCP_TOKEN` in the gateway and client environments before starting them. Without it, the gateway generates a temporary token; neither token is printed.

## Build

The Node packages run directly from source; there is no compile or bundle step. Install from the lockfile:

```sh
npm ci --ignore-scripts --no-audit --no-fund
```

`--ignore-scripts` also skips `prepare`, so follow it with `npm run prepare` to install the Husky Git hooks (`.husky/pre-commit`, `.husky/pre-push`).

The Cloudflare Worker is a separate dependency tree: `npm ci --prefix packages/mcp-cloudflare --ignore-scripts --no-audit --no-fund`.

The only compiled artifact is the native `commanderd` daemon, built on approved fleet/CI lanes with the Rust toolchain pinned by `rust-toolchain.toml`:

```sh
cargo build --release --locked -p commanderd
```

`bash scripts/cloud-agent-install.sh` runs the complete cloud-agent bootstrap (Node install plus this native build); `npm run doctor:cloud-agent` verifies the result.

## Purpose

Commander gives ChatGPT, Cursor, Codex, Pi, Kater, ChefApp and other agents/harnesses one stable execution interface while keeping machine execution state on a small per-device daemon. MCP is a facade, not the core architecture. Commander is model-agnostic: it has no required LLM, model router or harness-specific execution engine.

Target properties:

- zero unexpected external telemetry or hosted-vendor callbacks;
- one lightweight always-on daemon per persistent device;
- stateless central gateway, durable device-local session/job state;
- persistent PTY sessions with cwd/env continuity;
- one-call execution with streaming and bounded autonomous task mode;
- structured results instead of consumers parsing terminal text;
- transactional file mutation, snapshots and reliable revert;
- tamper-evident audit events;
- capability-based authorization rather than command regex as the security boundary;
- explicit existing-device routing plus provider-neutral target provisioning;
- optional ephemeral sandbox capacity through target providers such as Daytona;
- private device routing over Tailscale, with optional ingress adapters (OpenAI Secure MCP Tunnel, Cloudflare, direct HTTP) in front of the gateway;
- ChefShare for snapshot/evidence storage and Brain for semantic event references;
- Kater integration as an adapter/overlay rather than tool-count explosion.

## Repository status

The checkout root is always what `git rev-parse --show-toplevel` reports.
On **weg54** it was independently observed as
`/home/joep/Code/GroepOnline/chefgroep-commander` on 2026-10-18.
Other hosts and historical workspace snapshots may use a `repo/` subdirectory.
Source, linked worktrees and installed runtime have distinct ownership; see
[Workspace layout](docs/WORKSPACE.md). Native builds run on fleet/CI, not Joep's laptop.
Devin Desktop Next and Devin Local client setup: [Devin MCP setup](docs/DEVIN.md).

The first-party foundation is now substantially converged on `main`: target fabric/grants, native process/task/search ownership, runtime health, typed control contracts, immutable native artifacts, transactional workspaces, portable release-health hardening, durable control-plane provenance/device routing, request-scoped policy budgets, first-party HTTP/stdio canary coverage and release-SHA-bound runtime evidence have landed.

Green code/CI is necessary but not sufficient for production retirement. Vendor-off canary/rollback and staged fleet rollout/retirement remain runtime acceptance concerns and require fresh evidence.

The source version is owned by `package.json` and checked against workspace manifests. Published versions and immutable artifacts are listed in [GitHub Releases](https://github.com/GroepOnline/chefgroep-commander/releases); publication is not deployment or vendor-retirement evidence. Tagged release procedure: `docs/RELEASE.md`. Architecture: `docs/ARCHITECTURE.md`. The human/operator explanation for models, harnesses, targets and Daytona is `docs/OPERATING-MODEL.md`.

Pinned donor: Desktop Commander MCP **0.2.47** (`9bd8422dd676d5ab93d977bcdcafb3ec58788bd3`) in `vendor/upstream-desktop-commander/`. It is a behavioral donor/reference, not a runtime dependency or control-plane authority. Evidence: `docs/audit/`. Canonical gates: `npm test` plus `cargo test --workspace --locked` on an approved Rust runner.

Do **not** retire or overwrite the current vendor installation before the runtime acceptance/retirement gates prove the complete first-party replacement and rollback contract.

## Architecture

![ChefGroep Commander Architecture](docs/diagrams/commander-architecture.svg)

Text equivalent:

```text
ChatGPT / Cursor / Codex / Pi / Kater / ChefApp / other harness
                         |
              MCP / task adapters
              (stdio | HTTP)
                         |
             commander-gateway
              auth + policy
                         |
              target contract
                /                \
      existing fleet device    provisioned target
                               (e.g. Daytona)
                \                /
                  commanderd/task
                         |
                   host runtime

Snapshots/evidence -> ChefShare
Semantic event refs -> Brain
```

A Daytona sandbox is separately provisioned compute. It is not a sandbox wrapper around existing ChefGroep servers. Existing device execution remains explicitly addressed; provisioned targets use the provider-neutral target fabric. Generalized placement/pools may be added as deterministic policy/scheduling and do not require an LLM inside Commander.

## Initial documents

- `wiki/Agent-Graph.md` and `docs/graph/agent-graph.html` — source-derived agent/code/CI map and self-contained interactive explorer.
- `docs/ARCHITECTURE.md` — target system design and boundaries.
- `docs/OPERATING-MODEL.md` — practical model/harness/target/Daytona boundaries.
- `docs/protocol/v1.md` — versioned types, addressing, audit chain, FTS redaction.
- `docs/SECURITY.md` — threat model and security invariants.
- `docs/ROADMAP.md` — staged migration/rewrite plan.
- `docs/UPSTREAM-BASELINE.md` — rules for importing and stripping Desktop Commander.
- `docs/adr/ADR-0007-multiple-ingress-adapters.md` — optional OpenAI / Cloudflare / direct ingress.
- `docs/CURSOR-CLOUD-PROMPT.md` — execution brief for Cursor Cloud.
- `THIRD_PARTY.md` — upstream attribution and license obligations.

## Non-goals

- Reproducing Desktop Commander's hosted remote service.
- Running a dedicated LLM or inference service inside Commander.
- Routing between OpenAI/Anthropic/other models inside Commander.
- Creating separate ChatGPT/Codex/Pi/Claude execution engines.
- Turning repository CI into a Commander product responsibility.
- Treating a regex blocklist as a sandbox.
- Shipping PDF/Excel/UI helpers in the headless core.
- Persisting secrets into shell history, audit FTS or Brain memory.
- Making every internal capability a separate top-level Kater MCP tool.

## Bootstrap rule

Fork/clone for evidence and compatibility, then rewrite behind a stable protocol. Preserve upstream MIT attribution for copied/substantially derived code. Keep upstream read-only and never auto-merge upstream changes into Commander. Husky's `prepare` installs `.husky/pre-push`, which runs `npm run lint` (`npm run typecheck` and `npm test` already run in `.husky/pre-commit`).
