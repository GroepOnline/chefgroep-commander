# Roadmap

## Current execution order — M4 before M5

The original phases below describe architectural buildup. Production replacement is now governed by Linear M4 gates:

1. CHE-197 native durability/reconciliation, CHE-198 immutable releases and CHE-195 direct ChatGPT access;
2. CHE-199 real vendor-off canary plus rollback proof;
3. CHE-200 staged fleet rollout, drift detection and vendor retirement;
4. only then M5 target fabric, sandboxes, placement, ChefShare/Brain productization and ChefApp expansion.

A completed bootstrap phase is not evidence that vendor Desktop Commander can be retired. CHE-196 is the retirement authority.

## Phase 0 — Freeze and evidence

Goal: understand exactly what is being retained/replaced before destructive cleanup.

- pin upstream DesktopCommanderMCP `0.2.47` as the behavioral reference;
- record upstream commit/tag and MIT license;
- inspect privacy fork only as a research/diff source;
- inventory telemetry, onboarding, hosted remote, PDF/Excel/UI, search, process, file and config modules;
- capture golden behavior tests for command execution, PTY interaction, file read/write/edit, search and configuration;
- map every external network call and install-time binary download;
- do not touch current production installs.

Exit: baseline report + test suite + removal manifest.

## Phase 1 — Strip the donor

Goal: minimal compatibility shell without vendor callbacks/bloat.

Remove or disable:

- capture/usage/analytics/AB/feedback/onboarding callbacks;
- hosted remote/Supabase coupling;
- browser/promotional flows;
- PDF/Excel/image/UI widget stack from headless core;
- external ripgrep binary/install logic;
- auto-update behavior that can silently reintroduce upstream code.

Add a temporary native-JS search fallback only to preserve basic behavior until the Rust search engine lands.

Exit: tests pass; egress test proves no unexpected destinations.

## Phase 2 — Protocol and audit foundation

Landed in CHE-163 (this branch):

- versioned internal protocol independent of MCP (`packages/protocol`, `docs/protocol/v1.md`);
- structured result envelope with bounded windows, cursors, blob refs, `snapshot_id` / `audit_id`;
- explicit `device_id/session_id/job_id` addressing (PID is local only);
- SQLite audit/event schema + FTS5 over redacted metadata;
- application-level append-only semantics + hash-chained records + checkpoint verify;
- mcp-compat `write_file` / `start_process` return protocol `RunResult` structured content.

Exit: MCP compatibility adapter uses the protocol rather than returning only raw strings.

## Phase 3 — Process subsystem rewrite

- persistent PTY sessions;
- durable cwd/env overlays;
- process-group supervision;
- background jobs + stable IDs;
- poll/cancel/timeout/auto-kill;
- streaming output;
- child cleanup/no-zombie tests;
- per-session/device affinity hard requirement.

Start extracting the subsystem into Rust `commanderd`.

Exit: long-lived canary daemon survives reconnects/restarts according to defined persistence semantics.

## Phase 4 — Files, search and snapshots

- optimistic concurrency with `expected_hash`;
- dry-run for mutations;
- unique occurrence validation;
- atomic temp+fsync+rename writes;
- content-addressed pre-image backup;
- selective/full revert;
- [x] embedded Rust recursive regex/file search (`commanderd search-json`, CHE-213);
- files_changed manifest generation.

Exit: mutation crash/revert tests green.

## Phase 5 — Policy and isolation

- strict `allowedDirectories` with no fallback;
- principal/capability model;
- per-tool/per-principal rate limits;
- bounded execution budgets;
- clean child environment + secret broker hooks;
- Linux service user/cgroups/namespaces/seccomp/Landlock exploration;
- regex blocked commands retained only as UX guard.

Exit: threat-model test matrix green on canary.

## Phase 6 — Gateway and remote transport

- stateless `commander-gateway`;
- Streamable HTTP MCP so **ChatGPT** (and other cloud agents) can call Commander without vendor remote/Supabase;
- **multiple ingress adapters** (ADR-0007): OpenAI Secure MCP Tunnel (optional OpenAI-specific private ingress), Cloudflare Access/Tunnel (alternative/fallback), direct Streamable HTTP, stdio; future adapters allowed;
- Tailscale private gateway-to-device path (not an ingress adapter, not ChatGPT-to-device);
- device keypairs/authenticated channels;
- no public daemon ports — `commanderd` has no OpenAI dependency and no public inbound from the OpenAI adapter;
- reconnect-safe routing and health inventory;
- OpenAI adapter pin: `third_party/openai-tunnel-client.lock.json` (exact release, never `latest`). Runtime supervision is a later lane. OpenAI is not required for Commander health.

Exit: ChatGPT Developer Mode connector + two-host remote execution with stable device routing and no Supabase/vendor dependency. At least one ingress adapter can reach the gateway; disabling OpenAI ingress must not fail the canary.

## Phase 7 — One-call task execution

- `machine.run` wait policies and progress streaming;
- `machine.task` bounded autonomous worker loop;
- completion conditions;
- step/time/resource/path budgets;
- task evidence bundle and summary.
- trusted `machine.screenshot` / `screen.capture` path using desktop authority (ADR-0008);

Exit: a caller can request a bounded fix/test task without repeated external terminal polling calls.

## Phase 8 — ChefGroep integration

- Kater adapter/chain integration without gateway tool explosion;
- ChefShare snapshot/evidence backend;
- Brain semantic event references;
- Herdr/CI service identities;
- fleet observability view: uptime, sessions, jobs, recent calls, errors.

Exit: Commander is usable as ChefGroep's first-party execution substrate.

## Phase 9 — Migration

- canary host;
- side-by-side run with upstream Desktop Commander;
- behavioral comparison;
- rollback drill;
- staged device migration;
- only then retire upstream remote service process.

## Explicitly deferred

- broad Windows parity before Linux core is stable;
- rich document processing inside the daemon;
- fuzzy/indexed code search unrelated to basic execution needs;
- public multi-tenant SaaS behavior;
- automatic upstream merges.

## M5 — Target fabric (unparked after M4)

- provider-neutral `target.prepare` and `SandboxProvider` contract (CHE-190);
- Daytona first adapter, ChefGroep provider second;
- provisioning profiles and governed secret/workload identity;
- placement/pools and capability-aware routing (CHE-192);
- warm pools only after reset/isolation proof.

The M4 execution core is substantially landed, but **M4 cutover is not complete** until CHE-199 vendor-off canary + rollback and CHE-200 staged fleet rollout/retirement are proven. M5 must not move GitHub merge authority away from the existing local self-hosted runner fleet or mutate the proven M4 production path implicitly.


## Current convergence — 2026-09-03

- Landed in the current wave: PRs #16, #33, #38, #40, #41, #42, #44, #45, #46, #50 and #51.
- PR #44's Node/SQLite FTS5, native-artifact provenance, and CI/runtime hardening are now baseline on `main`.
- PR #45's durable execution provenance and explicit device/adapter route inventory are now baseline on `main`.
- PRs #50 and #51 refreshed exact-head validation and nested-product-Git documentation.
- The next production-facing work is CHE-199's vendor-off canary and rollback evidence, followed by CHE-200's staged fleet rollout, drift/version inventory, and retirement gates.
- Explicit `device_id` remains required for durable machine execution; registry eligibility is fail-closed filtering, not generalized placement.
- CHE-199 and CHE-200 remain the hard vendor-retirement gates. Green PRs do not by themselves make M4 complete.
