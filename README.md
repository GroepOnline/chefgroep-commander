# ChefGroep Commander

> **Current truth · 2026-09-06.** Repository `main` and exact-head GitHub PR/CI evidence are code authority; Linear is execution authority; live fleet/cutover claims require direct runtime evidence. At the start of this documentation refresh, `main` is `96e3b29701adfdc68253e4bc20c776a9b5cbfd45` and the open PR queue is empty. Target architecture below is not deployment proof. The remaining production-retirement/runtime acceptance gates are not claimed complete here.

ChefGroep Commander is a private, first-party distributed execution substrate for secure local and remote machine control. It starts from the workflows proven by Desktop Commander MCP, but is intentionally designed to outgrow the upstream implementation rather than remain a cosmetic privacy fork.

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

The checkout root is the project root: work directly in
`/home/joep/Code/GroepOnline/chefgroep-commander`, not `repo/`.
Source, linked worktrees and installed runtime have distinct ownership; see
[Workspace layout](docs/WORKSPACE.md). Native builds run on fleet/CI, not Joep's laptop.

The first-party foundation is now substantially converged on `main`: target fabric/grants, native process/task/search ownership, runtime health, typed control contracts, immutable native artifacts, transactional workspaces, portable release-health hardening, durable control-plane provenance/device routing, request-scoped policy budgets, first-party HTTP/stdio canary coverage and release-SHA-bound runtime evidence have landed.

Green code/CI is necessary but not sufficient for production retirement. Vendor-off canary/rollback and staged fleet rollout/retirement remain runtime acceptance concerns and require fresh evidence.

Product version `0.2.0` was [published on 2026-09-08](https://github.com/GroepOnline/chefgroep-commander/releases/tag/v0.2.0) from `997a4c5fa20aa282fc4ee2a9b99d71e7b372a064`. Publication is not deployment or vendor-retirement evidence, and later `main` changes are not part of that immutable release. Candidate history and remaining runtime gates: `docs/releases/v0.2.0-rc.md`. Tagged immutable release procedure: `docs/RELEASE.md`. Architecture: `docs/ARCHITECTURE.md`. The human/operator explanation for models, harnesses, targets and Daytona is `docs/OPERATING-MODEL.md`.

Pinned donor: Desktop Commander MCP **0.2.47** (`9bd8422dd676d5ab93d977bcdcafb3ec58788bd3`) in `vendor/upstream-desktop-commander/`. It is a behavioral donor/reference, not a runtime dependency or control-plane authority. Evidence: `docs/audit/`. Canonical gates: `npm test` plus `cargo test --workspace --locked` on an approved Rust runner.

Do **not** retire or overwrite the current vendor installation before the runtime acceptance/retirement gates prove the complete first-party replacement and rollback contract.

## Architecture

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

Fork/clone for evidence and compatibility, then rewrite behind a stable protocol. Preserve upstream MIT attribution for copied/substantially derived code. Keep upstream read-only and never auto-merge upstream changes into Commander.
