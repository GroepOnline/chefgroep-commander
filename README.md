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
- private device routing over Tailscale, with Cloudflare at the external auth/edge boundary;
- ChefShare for snapshot/evidence storage and Brain for semantic event references;
- Kater integration as an adapter/overlay rather than tool-count explosion.

## Repository status

Stacked drafts: CHE-161 audit, CHE-162 strip, CHE-163 protocol (`docs/protocol/v1.md`), CHE-167 ChatGPT Streamable HTTP loopback gateway. Do not treat any of these as a live Desktop Commander replacement yet.

Pinned donor: Desktop Commander MCP **0.2.47** (`9bd8422dd676d5ab93d977bcdcafb3ec58788bd3`) in `vendor/upstream-desktop-commander/`. Evidence: `docs/audit/`. Tests: `npm test`.

Do **not** deploy over the current Desktop Commander installation yet. The first implementation lane must establish an upstream baseline and behavioral tests before deleting or replacing code.

## Architecture

```text
ChatGPT / Cursor / Codex / Kater
              |
     MCP / task adapters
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
External MCP edge -> Cloudflare Access/Tunnel
```

## Initial documents

- `docs/ARCHITECTURE.md` — target system design and boundaries.
- `docs/protocol/v1.md` — versioned types, addressing, audit chain, FTS redaction.
- `docs/SECURITY.md` — threat model and security invariants.
- `docs/ROADMAP.md` — staged migration/rewrite plan.
- `docs/UPSTREAM-BASELINE.md` — rules for importing and stripping Desktop Commander.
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