# Roadmap

## Product delivery and real user acceptance

The **[Product Vision](PRODUCT-VISION.md)** and **[Control Center UX contract](PRODUCT-EXPERIENCE.md)** define who Commander serves and what the client must actually do. The [Product Delivery gates](PRODUCT-DELIVERY.md) map M4, real ChatGPT-web acceptance, Control Center, GUI consent, disposable sandbox and independently deployable external product milestones. Track cross-functional productization in [implementation epic #217](https://github.com/GroepOnline/chefgroep-commander/issues/217).

Those documents propose a user-facing delivery contract; the following source/ADR/runtime gates remain authoritative. In particular, an isolated demo proof never substitutes for the installed vendor-off canary and rollback.

## Current execution order — runtime acceptance before broad M5 rollout

The original phases below describe architectural buildup. Production replacement remains governed by the runtime acceptance/retirement gates:

1. prove the real installed-agent canary and rollback contract against an exact immutable release identity;
2. perform staged fleet rollout, drift detection and vendor retirement only after that proof;
3. continue M5 target fabric, sandboxes, placement, ChefShare/Brain productization and ChefApp expansion without changing Commander core boundaries implicitly.

A completed bootstrap phase or green source PR is not evidence that vendor Desktop Commander can be retired. Runtime/cutover truth requires fresh execution evidence.

The **historical v0.2.3 release-line sequence** (#95 → #90 → #94 →
`v0.2.3` → canary/rollback → CHE-200 rings → M5) is preserved in
[the 2026-09-13 plan](plans/2026-09-13-001-v0.2.3-cutover-plan.md).
It is not current release state: the source was verified as `0.3.4` and the
latest published GitHub release as `v0.3.3` on 2026-10-18. Always verify
latest tags, installed bytes and real canary receipts anew.
The operator-facing fleet/runs/audit/releases contract for CHE-200 is
[FLEET-VISIBILITY.md](FLEET-VISIBILITY.md); the device-identity target is ADR-0017.

## Architectural invariants for every roadmap phase

- Commander is model- and harness-agnostic. ChatGPT, Codex, Pi, Claude, ChefApp, CI and future clients terminate on the same execution contracts.
- Commander has no required Astra, Sol, Terra or other LLM and does not perform model/provider routing.
- Natural-language planning may happen in a caller/harness or ChefFactory; prompts express intent, never authority.
- Durable existing-device execution remains explicitly addressed where `device_id` is required. Commander must not silently move an explicit host request to another host or to Daytona.
- Daytona is one optional `SandboxProvider` that provisions new separate compute. It is not a sandbox layer around existing ChefGroep servers.
- Generalized placement/pools may resolve target requirements using ordinary policy, inventory, lifecycle, health, capabilities and resources. An LLM inside Commander is not a prerequisite.

See `docs/OPERATING-MODEL.md` for the operator-facing version of these boundaries.

## 2.x product boundary and release sequencing

The post-cutover product rule is **chat-first standalone core before broader product coupling**:

1. the 2.0.x line must preserve direct ChatGPT operator parity while CHE-200 converges the supported fleet and retires vendor Desktop Commander;
2. Commander core must remain independently deployable without ChefFactory, Brain, ChefShare, Kater or Herdr;
3. M5 providers/placement may expand the execution fabric only through stable provider contracts;
4. ChefGroep-specific behavior must attach through explicit extensions/adapters;
5. public/self-hosted packaging and a future hosted control plane may reuse the same core, gateway, daemon and protocol without a ChefGroep fork.

Before treating M5 productization as complete, remove organization-specific assumptions from generic target contracts. In particular, repository allowlists and workload-grant issuers must become injected policy/provider seams rather than hard-coded `GroepOnline`/ChefFactory behavior. The secure default remains fail-closed. Tracked by CHE-243.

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

Landed in CHE-163:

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

The isolation line is the security gain for the device daemon. A message bus, a graph database, a scratch image with the host root mounted, or `User=root` does not replace it (ADR-0028).

Exit: threat-model test matrix green on canary.

## Phase 6 — Gateway and remote transport

- stateless `commander-gateway`;
- Streamable HTTP MCP so **ChatGPT** and other cloud agents can call Commander without vendor remote/Supabase;
- **multiple ingress adapters** (ADR-0007): OpenAI Secure MCP Tunnel (optional OpenAI-specific private ingress), Cloudflare Access/Tunnel (alternative/fallback), direct Streamable HTTP, stdio; future adapters allowed;
- Tailscale private gateway-to-device path (not an ingress adapter, not ChatGPT-to-device);
- device keypairs/authenticated channels;
- no public daemon ports — `commanderd` has no OpenAI dependency and no public inbound from the OpenAI adapter;
- reconnect-safe routing and health inventory;
- OpenAI adapter pin: `third_party/openai-tunnel-client.lock.json` (exact release, never `latest`). OpenAI is not required for Commander health.

Exit: first-party cloud-agent access + two-host remote execution with stable device routing and no Supabase/vendor dependency. At least one ingress adapter can reach the gateway; disabling OpenAI ingress must not fail the canary.

ADR-0025 adds the serverless control spine without moving this exit. The gateway can host that graph in-process, and a loopback Worker can plan the same walk. `commanderd` stays the resident leaf.

## Phase 7 — One-call task execution

- `machine.run` wait policies and progress streaming;
- `machine.task` bounded autonomous worker loop;
- transport-independent operation coordinator: `applied != verified`, dependency DAG, bounded speculative depth (default 5), async verification, taint propagation and durable rollback/compensation receipts (ADR-0011);
- completion conditions;
- request-scoped step/time/resource/path budgets;
- task evidence bundle and summary;
- trusted `machine.screenshot` / `screen.capture` path using desktop authority (ADR-0008).

Exit: a caller can request a bounded fix/test task without repeated external terminal polling calls.

## Phase 8 — ChefGroep integration (extensions only)

- Kater adapter/chain integration without gateway tool explosion;
- ChefShare snapshot/evidence backend;
- Brain semantic event references;
- Herdr/CI service identities;
- fleet observability view: uptime, sessions, jobs, recent calls, errors.
- keep all ChefGroep-specific integrations behind stable Commander extension/event/evidence contracts; no core package may require ChefFactory, Brain, ChefShare, Kater or Herdr to boot or execute.

Exit: Commander is usable as ChefGroep's first-party execution substrate.

## Phase 9 — Migration

- canary host;
- side-by-side run with upstream Desktop Commander;
- real installed-agent comparison over first-party HTTP and stdio paths;
- immutable activated-release SHA/provenance evidence;
- vendor-off proof;
- rollback drill;
- staged device migration;
- only then retire upstream remote service/processes.

## Explicitly deferred

- broad Windows parity before Linux core is stable;
- rich document processing inside the daemon;
- fuzzy/indexed code search unrelated to basic execution needs;
- public multi-tenant SaaS behavior;
- automatic upstream merges;
- embedding an LLM/model router into Commander core.

## M5 — Target fabric

- provider-neutral `target.prepare` and `SandboxProvider` contract (CHE-190);
- Daytona first adapter, ChefGroep provider second;
- provisioning profiles and governed secret/workload identity;
- placement/pools and capability-aware routing (CHE-192);
- warm pools only after reset/isolation proof.
- externalize repository-owner allowlists and workload-grant issuance so generic target code is organization-neutral while deployments remain fail-closed by default;
- define packaging boundaries for standalone/self-hosted Commander and optional ChefGroep/private extensions.

### Existing devices versus provisioned targets

Existing devices already exist and remain explicitly routable. Daytona creates separate new sandbox compute through `TargetFabric`; it does not modify or virtualize an existing ChefGroep host. A future pool scheduler may choose among eligible target classes only when the caller/workflow uses a placement-capable contract. It must not reinterpret an explicit `device_id` request.

The M4 execution core is substantially landed, but production retirement is not complete until the real vendor-off canary, rollback and staged fleet retirement are proven. M5 must not move GitHub merge authority away from the existing local self-hosted runner fleet or mutate the proven production path implicitly.

## Foundation reconciliation

See [Foundation](FOUNDATION.md) for the source acceptance matrix, branch and PR
reconciliation, recovered fixes and remaining runtime evidence. The historical
phases above describe scope, not a live deployment checklist. GitHub Issues #55
and #57 retain the ChatGPT-web and installed-agent acceptance gates.
