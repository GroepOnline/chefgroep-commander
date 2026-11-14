# Architecture atlas: code ownership, APIs, contracts and boundaries

**Source SHA:** `221e360ae77a62e6a8cb512041564a171dea8745`. Links use repo-relative paths; verify at this SHA. This maps implementation and intent separately.

## One request from an agent to a device

1. Caller/harness (ChatGPT, Codex, Cursor, Pi, ChefApp, Kater) sends MCP stdio or Streamable HTTP to a configured ingress. Optional tunnel transports are not execution authorities.
2. `packages/gateway/src/server.mjs` `createGateway` (line 494) binds **only loopback**, initializes request identity and auth, policy, supervisor, optional native daemon client, optional target fabric and private remote routing.
3. `handleRpc` (line 743) implements protocol dispatch, request idempotency, bearer/OAuth identity, device requirements, call validation and structured results. Screenshot forwarding has a distinct caller-auth check (around line 903) before device hop.
4. `packages/policy` and `packages/protocol` provide deterministic validation, identity/quotas/budgets and versioned result semantics. Prompt text is never the authorization root.
5. `packages/gateway/src/remote-router.mjs` resolves explicit devices through eligible private endpoints, preserving the security boundary on the destination. Offline or ineligible device must not silently reroute.
6. Local `packages/jobs` and `packages/tasks` implement session, job, persistence, control, idempotency and compatibility fallback; native client dispatches `commanderd supervise-json` when configured.
7. `crates/commanderd` implements Rust process, native search, runtime ledger/reconciliation and snapshots; `main.rs` dispatches `search-json`, `run-json`, `supervise-json`. `run-json` itself accepts only `wait=exit` (line 100); broader wait semantics are not proven by that subcommand alone.
8. Results, audit and evidence are separate: `packages/audit` hash chains redacted metadata; `packages/evidence` integrates semantic refs; `packages/files` owns mutation preimages and guarded revert; `packages/execution` owns verification/compensation.

## Source map by package (19 September baseline)

| Package/crate | Role and evidence entry point | Boundary / limitation |
|---|---|---|
| `packages/gateway` | HTTP MCP + tool registry, auth, OAuth, route, app surface, observability, release identity: `src/server.mjs`, `src/cli.mjs` | Gateway keeps no durable shell; native/Node selection is configured. Loopback only. |
| `packages/mcp-compat` | donor-derived source-only legacy MCP schema/handlers (`src/server.ts`); separate first-party stdio bridge `bin/commander-stdio.mjs` | Do not conflate legacy TS with production gateway; launching bridge requires loopback URL and configured token. |
| `packages/protocol` / `crates/protocol` | canonical IDs, request/execution identity, envelope, job lifecycle; Rust typed counterpart | Cross-language compatibility needs continuous tests rather than relying on names alone. |
| `packages/policy` | capability grants, device registry, workloads, quotas, isolation probe, rate limits | Regex command blocklist is UX not sandbox; OS isolation status is platform-dependent. |
| `packages/jobs` | supervisor/session, native client/search, disk ledger, wait, leases, idempotency, runtime health | Persistence of metadata does not mean a live child survives daemon loss. |
| `packages/tasks` | bounded task manager/runner, native task bridge | Agent binary and explicit policy required; no dedicated model inside Commander. |
| `packages/execution` | execution coordinator/runtime/ledger, causal verify and compensation | Applied != verified; a failed rollback is a distinct outcome. |
| `packages/execution-workspace` | workspace execution adapter | Must enforce guarded source mutation rather than bypassing file engine. |
| `packages/files` | atomic write, expected hash, diff, snapshot, guarded revert, workspace transaction | Snapshot identity is not equal to irreversible deployment rollback. |
| `packages/audit` | SQLite schema, hash chain, redact, verify (`src/store.js`) | SQLite isn't natively append-only; tamper detection is at application layer. |
| `packages/evidence` | ChefShare and Brain-safe evidence references | Optional extension semantics, not external service prerequisite for core. |
| `packages/screen` | trusted desktop capture, XDG Portal and X11 selection | Never silently downgrade Wayland portal denial to X11. Capture is privileged. |
| `packages/targets` | provider contract, target fabric, Daytona, TTL/grants, artifact bootstrap, placement and exclusive leases | Daytona is *separate provisioned compute*, not a sandbox around Jan/AWS. No implicit reroute of explicit device. |
| `packages/ingress` | registry/status for optional ingress | OpenAI, Cloudflare and direct transports must not fork machine semantics. |
| `packages/ingress-openai-tunnel` | pinned external tunnel binary lifecycle/locks/secrets | Adapter, not daemon dependency; checksum verification required. |
| `crates/commanderd` | Rust process/search/runtime/supervisor/snapshot implementation | Local on-device execution; deployed native binary must match release manifest. |

## Selected source anchors on the immutable head

- [Gateway constructor](https://github.com/GroepOnline/chefgroep-commander/blob/221e360ae77a62e6a8cb512041564a171dea8745/packages/gateway/src/server.mjs#L494), [request handler](https://github.com/GroepOnline/chefgroep-commander/blob/221e360ae77a62e6a8cb512041564a171dea8745/packages/gateway/src/server.mjs#L743), [screen authorization](https://github.com/GroepOnline/chefgroep-commander/blob/221e360ae77a62e6a8cb512041564a171dea8745/packages/gateway/src/server.mjs#L903).
- [Native command dispatcher](https://github.com/GroepOnline/chefgroep-commander/blob/221e360ae77a62e6a8cb512041564a171dea8745/crates/commanderd/src/main.rs#L47), [native task client](https://github.com/GroepOnline/chefgroep-commander/blob/221e360ae77a62e6a8cb512041564a171dea8745/packages/jobs/src/commanderd-client.js#L5).
- [Policy](https://github.com/GroepOnline/chefgroep-commander/blob/221e360ae77a62e6a8cb512041564a171dea8745/packages/policy/src/policy.js#L51), [remote router](https://github.com/GroepOnline/chefgroep-commander/blob/221e360ae77a62e6a8cb512041564a171dea8745/packages/gateway/src/remote-router.mjs#L95), [audit store](https://github.com/GroepOnline/chefgroep-commander/blob/221e360ae77a62e6a8cb512041564a171dea8745/packages/audit/src/store.js#L151), [placement resolver](https://github.com/GroepOnline/chefgroep-commander/blob/221e360ae77a62e6a8cb512041564a171dea8745/packages/targets/src/placement.js#L287).

## Strict product separation

Commander is an execution substrate, not a model router, LLM host, ChefFactory submodule or Herdr runtime. ChefFactory may orchestrate, Kater integrate authenticated actions, ChefShare hold evidence, Brain semantic refs, Status display derived redacted state. None becomes implicit authorization or availability prerequisite in the core. The independent boundary checker passed on this SHA, but all external service contracts still require integration acceptance.

See [current status](2026-09-19-Current-State.md), [execution and security](2026-09-19-Execution-and-Security.md), [provenance](2026-09-19-Code-Provenance.md) for what is derived from donor, and [architecture specification](../ARCHITECTURE.md) for design intent rather than exact current runtime truth.
