# ChefGroep Commander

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

The compatibility/security foundation through `machine.run`, `machine.task`, Linux service packaging, Tailscale routing and edge auth is merged on `main`. The active replacement-critical lane is **CHE-196 / M4 — Production Cutover & Vendor Independence**.

CHE-214 (runtime health and cutover diagnostics) is merged on main (`e96624f`). CHE-215 (platform-native immutable artifacts and activation) is open on restacked head `faa7696` with exact-head APPROVE.

CHE-202 adds the trusted `machine.screenshot` / `screen.capture` path on top of that foundation without changing the vendor-off migration boundary.

CHE-213 native embedded search is merged; CHE-203 native process/task ownership is merged. CHE-197 (native durability/reconciliation) completion gates remain pending.

Vendor Desktop Commander remains the production rollback path until the M4 vendor-off canary (CHE-199), rollback drill and staged fleet gates (CHE-200) are green.

Product version is `0.1.0`. How to cut a tagged immutable release is in `docs/RELEASE.md`.

Pinned donor: Desktop Commander MCP **0.2.47** (`9bd8422dd676d5ab93d977bcdcafb3ec58788bd3`) in `vendor/upstream-desktop-commander/`. Evidence: `docs/audit/`. Tests: `npm test` plus `cargo test --workspace --locked` on an approved Rust runner.

Do **not** retire or overwrite the current vendor installation before CHE-199 proves the complete first-party contract with vendor stopped on a canary.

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
