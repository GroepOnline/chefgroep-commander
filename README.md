# ChefGroep Commander

> **Current truth · 2026-09-03.** Repository `main` and exact-head GitHub PR/CI evidence are code authority; Linear is execution authority; live fleet/cutover claims require direct runtime evidence. Target architecture below is not deployment proof. PRs #44, #45 and #46 are merged into `main`; the remaining M4 production-retirement gates are CHE-199 and CHE-200, which are not claimed complete here.

ChefGroep Commander is a private, first-party distributed execution substrate for secure local and remote machine control. It starts from the workflows proven by Desktop Commander MCP, but is intentionally designed to outgrow the upstream implementation rather than remain a cosmetic privacy fork.

## Purpose

Commander gives ChatGPT, Cursor, Codex, Kater and other agents one stable execution interface while keeping machine execution state on a small per-device daemon. MCP is a facade, not the core architecture.

Target properties:

- zero unexpected external telemetry or hosted-vendor callbacks;
- one lightweight always-on daemon per device;
- stateless central gateway, durable device-local session/job state;
- persistent PTY sessions with cwd/env continuity;
- one-call execution with streaming and bounded autonomous task mode;
- structured results instead of consumers parsing terminal text;
- transactional file mutation, snapshots and reliable revert;
- tamper-evident audit events;
- capability-based authorization rather than command regex as the security boundary;
- private device routing over Tailscale, with optional ingress adapters (OpenAI Secure MCP Tunnel, Cloudflare, direct HTTP) in front of the gateway;
- ChefShare for snapshot/evidence storage and Brain for semantic event references;
- Kater integration as an adapter/overlay rather than tool-count explosion.

## Repository status

The checkout root is the project root: work directly in
`/home/joep/Code/GroepOnline/chefgroep-commander`, not `repo/`.
Source, linked worktrees and installed runtime have distinct ownership; see
[Workspace layout](docs/WORKSPACE.md). Native builds run on fleet/CI, not Joep's laptop.

The first-party foundation is now substantially converged on `main`: target fabric/grants, native process/task/search ownership, runtime health, typed control contracts, immutable native artifacts, transactional workspaces, portable release-health hardening, and durable control-plane provenance/device routing have landed. M4 production cutover remains gated separately by CHE-199 and CHE-200.

**PR #44 is merged** and its runtime/CI hardening is now baseline on `main`. Commander requires **Node >=22.22.1 with SQLite FTS5**; CI proves the capability explicitly instead of trusting a Node major/minor label. Native `--require-native` artifact verification also requires target/checksum plus glibc and pinned build-image provenance, and smoke/release workflows must use the same authority.

**PR #45** landed durable adapter-aware execution provenance plus explicit device/adapter lifecycle and capability routing. **PR #46** landed the Cloud-Agent/MCP environment slice, including first-party MCP registration and opt-in gateway bearer authentication. Both are now part of `main`; exact-head GitHub evidence remains the authority for future changes, while live fleet/cutover claims still require direct runtime evidence.

M4 remains governed by **CHE-196 — Production Cutover & Vendor Independence**. Green code/CI is necessary but not sufficient: vendor Desktop Commander remains the rollback path until **CHE-199** proves the full vendor-off canary + rollback drill and **CHE-200** proves staged fleet rollout, drift/version inventory and retirement gates.

Product version is `0.2.0` (release candidate; not publication or deployment evidence). Candidate scope and pending gates: `docs/releases/v0.2.0-rc.md`. Tagged immutable release procedure: `docs/RELEASE.md`. Current architecture and migration truth: `docs/ARCHITECTURE.md`, `docs/ROADMAP.md`, Linear project **ChefGroep Commander**, and the M4/M5 Notion runbooks.

Pinned donor: Desktop Commander MCP **0.2.47** (`9bd8422dd676d5ab93d977bcdcafb3ec58788bd3`) in `vendor/upstream-desktop-commander/`. It is a behavioral donor/reference, not a runtime dependency or control-plane authority. Evidence: `docs/audit/`. Canonical gates: `npm test` plus `cargo test --workspace --locked` on an approved Rust runner.

Do **not** retire or overwrite the current vendor installation before CHE-199/CHE-200 prove the complete first-party replacement and rollback contract.

## Architecture

```text
ChatGPT / Cursor / Codex / Kater
              |
   MCP / task adapters
   (stdio | Streamable HTTP)
              |
 optional ingress adapters
 OpenAI Secure MCP Tunnel | Cloudflare | direct HTTP
              |
     stateless gateway
     auth + policy + routing
              |
       Tailscale network
              |
       commander daemon
  PTY | jobs | files | search
 audit | snapshots | policy
              |
      host operating system

Snapshots/evidence -> ChefShare
Semantic event refs -> Brain
Ingress adapters (ADR-0007): OpenAI tunnel optional;
  Cloudflare alternative/fallback; direct HTTP and stdio remain valid.
commanderd has no OpenAI dependency and no public inbound port.
```

## Initial documents

- `docs/ARCHITECTURE.md` — target system design and boundaries.
- `docs/protocol/v1.md` — versioned types, addressing, audit chain, FTS redaction.
- `docs/SECURITY.md` — threat model and security invariants.
- `docs/ROADMAP.md` — staged migration/rewrite plan.
- `docs/UPSTREAM-BASELINE.md` — rules for importing and stripping Desktop Commander.
- `docs/adr/ADR-0007-multiple-ingress-adapters.md` — optional OpenAI / Cloudflare / direct ingress.
- `docs/CURSOR-CLOUD-PROMPT.md` — execution brief for Cursor Cloud.
- `THIRD_PARTY.md` — upstream attribution and license obligations.

## Non-goals

- Reproducing Desktop Commander's hosted remote service.
- Treating a regex blocklist as a sandbox.
- Shipping PDF/Excel/UI helpers in the headless core.
- Persisting secrets into shell history, audit FTS or Brain memory.
- Making every internal capability a separate top-level Kater MCP tool.

## Bootstrap rule

Fork/clone for evidence and compatibility, then rewrite behind a stable protocol. Preserve upstream MIT attribution for copied/substantially derived code. Keep upstream read-only and never auto-merge upstream changes into Commander.
