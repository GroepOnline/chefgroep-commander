# Architecture

## Product and API navigation

- [Commander Product Vision](PRODUCT-VISION.md) explains intended user value and distribution; it does not authorize any new execution authority.
- [Control Center Experience](PRODUCT-EXPERIENCE.md) specifies the human web/mobile surface that consumes the canonical gateway.
- [Delivery and proof gates](PRODUCT-DELIVERY.md) keeps source, CI, published artifacts, runtime and actual ChatGPT-web experience distinct.
- [Operations runbook](COMMANDER-OPERATIONS.md) identifies how to verify implementation and runtime outcomes.

The existing gateway, daemon, protocol, identity and provider boundaries below remain the source of truth; no independent browser execution engine is permitted.

## Decision

Commander is not an MCP server with extra helpers. It is a distributed execution system with MCP as one transport facade.

## Product boundary and extensibility model

Commander is a standalone execution substrate. ChefFactory, Brain, ChefShare, Kater, Herdr and other ChefGroep products are consumers or extensions of Commander; they are not part of the Commander trust root and must not become runtime prerequisites for the core. ChefGroep should dogfood the same core and stable contracts that a self-hosted or hosted external deployment uses.

Extensions are classified by responsibility instead of hidden product coupling:

- **core** — protocol, identity, policy, jobs/tasks, files, audit, gateway semantics and `commanderd`;
- **provider** — supplies execution targets behind stable target contracts, for example Daytona or a future Docker/Sprites/ChefGroep provider;
- **ingress/adapter** — connects a client or transport to the canonical Commander request contract, for example OpenAI/ChatGPT, Cloudflare, stdio or a future Claude/Cursor adapter;
- **extension/integration** — attaches product-specific behavior such as ChefFactory orchestration, Brain semantic events, ChefShare evidence storage, Kater routing or Herdr UX without changing core execution semantics.

A feature belongs in core only when it is universal execution semantics. Provider-specific lifecycle belongs in providers; client/protocol framing belongs in ingress/adapters; organization/product behavior belongs in extensions. Core packages must boot, test and execute without ChefFactory, Brain, ChefShare, Kater, Herdr or GroepOnline-specific infrastructure present. See ADR-0010.

## Components

### 1. `commander-gateway`

Stateless control-plane service. Responsibilities:

- authenticate callers;
- resolve principal -> capabilities;
- resolve device/session route;
- enforce request-level policy;
- expose MCP/HTTP adapters;
- stream progress/results;
- never own shell/process state;
- maintain device inventory that separates host health from execution-adapter health and rejects lifecycle/capability-ineligible routes.

When OAuth is configured, the same process is the MCP resource server: RFC 9728
metadata, first-connection `WWW-Authenticate`, and per-request token checks
(ADR-0015). It also serves the Dutch connect pages and a read-only operator
dashboard (ADR-0020). MCP client tokens and the human browser session are
different credentials. The public MCP URL is configuration
(`COMMANDER_OAUTH_RESOURCE`); core code does not embed a ChefGroep hostname.

The gateway may scale horizontally. A request must carry explicit `device_id` and stable session/job identifiers; implicit default-host routing is forbidden for durable sessions.

### 2. `commanderd`

One lightweight daemon per device. Linux first, later macOS/Windows service implementations.

Responsibilities:

- PTY/session lifecycle;
- process groups and background jobs;
- stdout/stderr ring buffers and cursors;
- cwd/env overlays per session;
- filesystem reads/search/mutations;
- snapshot creation/revert;
- local capability enforcement;
- audit event persistence;
- health/metrics endpoint.

Idle mode must be cheap. No Electron/browser runtime and no document-processing stack in the daemon. `commanderd` has no OpenAI dependency. On a host it is a native binary under a systemd service user. NATS, a permissions graph and a root scratch image are outside this process (ADR-0028).

### 3. Execution primitives

`machine.run` is deterministic execution. A call may wait for exit, regex, idle or timeout and may stream progress during the call.

`machine.task` is bounded autonomous execution. It may perform multiple internal run/read/edit/test iterations and returns when an explicit completion condition is reached. It must have policy limits: maximum wall time, steps, CPU/memory budget, affected paths and allowed capabilities.

Commander execution semantics are transport-independent. `applied` and `verified` are separate states: reversible/compensatable operations may advance a bounded speculative pipeline while asynchronous verification trails behind, subject to dependency requirements and `max_speculative_depth` (default 5). Verification failure taints causal descendants; recovery uses durable pre-image/compensation receipts and rollback itself must be verified. Irreversible effects default to verified-dependency barriers. See ADR-0011.

`machine.screenshot` is a narrow trusted, bearer-authenticated device capability for active-desktop capture. Wayland stays under XDG Desktop Portal authority and never falls back to X11 after denial/cancellation; X11 capture is selected only for an explicitly reported X11 session. Responses return verified PNG metadata/references plus an optional typed MCP image whose base64 `data` is at most 8 MiB characters. Managed local files use private permissions, bounded retention with restart TTL re-arm, and a capture rate limit plus live disk budget. See ADR-0008.

### 4. Target fabric and sandbox providers

Commander resolves execution destinations as targets rather than exposing SSH, Daytona, Docker or other provider details to callers. Persistent fleet devices remain the current production path; M5 adds ephemeral targets through `@chefgroep/commander-targets`.

`target.prepare` accepts a provider-neutral request (`provider`, profile, name, TTL, workspace metadata and opaque secret references). `TargetFabric` selects a `SandboxProvider` and returns normalized target identity, lifecycle state, capabilities, resources and provider evidence. Raw provider credentials are rejected before dispatch.

The first adapter is Daytona. Runtime composition exact-pins `@daytona/sdk` and reads Daytona authentication only from the Commander service environment; caller/MCP arguments never carry provider credentials. The default API destination is HTTPS `app.daytona.io`; any self-hosted/private HTTPS endpoint must be explicitly allowlisted with `COMMANDER_DAYTONA_APPROVED_API_HOSTS` (comma-separated hostnames), and arbitrary HTTPS hosts fail before SDK loading. Gateway exposure is explicit (`COMMANDER_DAYTONA_TARGETS=1`) and otherwise remains absent. Named boxes are not disposable by default. Destruction is fail-closed unless the target was explicitly prepared as disposable. Partial provisioning cleans up disposable targets and preserves named targets. Optional workspace preparation uses Daytona filesystem APIs on validated relative paths. The current ChefGroep composition can materialize allowlisted GitHub repositories through Daytona native Git: private clones require one short-lived service-side workload grant (max 15 minutes), never a caller token or persisted auth. Repository-owner policy and grant issuance are deployment/integration policy, not a universal Commander-core invariant. Existing checkouts require matching origin and requested branch. Runtime may inject `CommandWorkloadGrantBroker`, which talks only to the local ChefFactory `company-control-github-grant` helper. That helper owns the existing GitHub App signing material and returns one-repository `contents:read` credentials; Commander never reads the PEM. `commanderd` bootstrap accepts only an opaque artifact ref pinning source SHA + SHA-256. An injected artifact resolver must return in-memory bytes, immutable semver metadata and `provenance_verified=true`; Commander verifies the digest before Daytona lookup, uploads to fixed `.chef/bin/commanderd`, sets mode `755`, downloads the remote file back and verifies the digest again. CHE-198 now provides the immutable release artifact; until its output is wired into the M5 resolver seam, bootstrap fails before sandbox creation rather than fetching or building mutable code.

Local self-hosted GitHub runners remain CI/merge-gate authority. Daytona is isolated execution/staging capacity and must not inherit GitHub runner labels. The M4 execution core is substantially landed, but M4 cutover remains open until CHE-199 vendor-off canary/rollback and CHE-200 staged fleet retirement gates are executed. This M5 package does not alter production or merge authority. See ADR-0009.

### 5. Session model

A session is bound to exactly one device for its lifetime and contains shell/PTy state, cwd, env overlay, owner, creation time and TTL.

A job is bound to one session/device and contains process-group identity, output cursors, timeout, state and mutation references.

Canonical identity:

```text
<device_id>/<session_id>/<job_id>
```

No PID-only routing across devices.

### 5.1 Device and adapter eligibility (next control-plane lane)

PR #45 extends routing policy without changing the explicit-addressing contract. A provider-neutral registry tracks only facts used to gate an explicit route: device lifecycle, host health, capabilities, and route-adapter health/credential state. Placement-only fields such as roles and priorities are intentionally outside this registry. The registry may reject a `retired`, `revoked`, unhealthy or capability-ineligible route before forwarding, but durable execution still requires the caller's explicit `device_id`; there is no implicit host placement in `machine.run`.

Host health and route-adapter health are separate facts. The current remote route is the first-party Commander HTTP gateway and its inventory adapter key is `commander-http`; RDC may still appear as execution provenance for compatibility calls, but it is not the remote HTTP route adapter. A reachable host does not make its Commander HTTP endpoint eligible. The remote gateway/daemon remains a second authorization boundary after registry filtering. Registry denial is returned with a bounded eligibility category, not raw inventory or capability payloads.

The same lane adds durable adapter-aware execution provenance to the existing hash-chained audit store: adapter, correlation id, principal, repository/cwd metadata, duration, granted capabilities and a command hash where needed. Raw command text and secrets are not durable provenance fields. The finite lease authority already present in the control contract remains canonical.

### 6. Result envelope

Every execution result should be structured:

```json
{
  "status": "exited",
  "exit_code": 0,
  "stdout": "bounded window",
  "stderr": "",
  "stdout_cursor": 19382,
  "stderr_cursor": 0,
  "duration_ms": 1847,
  "cwd": "/srv/chef",
  "host": "az-01",
  "device_id": "...",
  "session_id": "...",
  "job_id": "...",
  "pid": 1234,
  "files_changed": [],
  "snapshot_id": "...",
  "audit_id": "..."
}
```

Large output is retained in bounded local storage/blob storage and referenced by cursor/blob id. Do not repeatedly inject unbounded terminal output into model context.

## Transport

MCP contract (ADR-0006): remote agents speak Streamable HTTP to `commander-gateway`. How that HTTP is reached is an **ingress adapter** (ADR-0007). Commander stays provider-neutral.

```text
ChatGPT / Cursor / Codex / Kater
        |            |              |
 OpenAI Secure    Cloudflare     Direct Streamable HTTP
 MCP Tunnel       Access/Tunnel  or stdio (laptop)
 (optional)       (alt/fallback)
        \            |              /
          commander-gateway
                    |
            Tailscale / private fleet
                    |
               commanderd
```

Internal Kater/Herdr/CI callers may use the private gateway directly. Cloudflare is one edge/auth adapter, not the execution backend. OpenAI Secure MCP Tunnel is one optional OpenAI-specific private ingress: a pinned `tunnel-client-runtime` long-polls OpenAI outbound and forwards to loopback `commander-gateway`. Direct Streamable HTTP remains valid. Future adapters are allowed if they terminate on the same gateway contract.

Tailscale is gateway-to-device / private fleet, never ChatGPT-to-`commanderd`.

`commanderd` has no OpenAI dependency and gets no public inbound port from the OpenAI adapter (or any other ingress adapter). Disabling the OpenAI adapter must not fail Commander health. Pin: `third_party/openai-tunnel-client.lock.json`. This is not a replacement for `commander-gateway`, Tailscale, or the MCP catalog.

The control spine is a serverless graph (`packages/graph`, ADR-0025). A request is a walk: ingress, identity, policy, and, for a device effect, explicit address and route, then a bounded audit envelope. Six of the seven catalog nodes are serverless and cost nothing while idle. The resident minority is `commanderd`. The graph never starts that leaf and never accepts a handler for it. The gateway is the combo host: it walks the spine in-process, then the existing device path performs the handoff. `GET /graph` publishes the catalog. A loopback Worker entry can host the same spine and return a plan without invoking the device. The source agent graph under `docs/graph/` stays evidence; it is not executable and it is not a route table. Four allowlisted module ids may be visited as serverless control steps (ADR-0026). Every walk step is hash-chained, and `commanderd` stays on that chain without being invoked (ADR-0027).

`packages/mcp-cloudflare` is an optional loopback-only Workers tools surface. Contract tools stay authless and report operator facts (identity and the documented `127.0.0.1:18791` gateway bind). `local_action` is a disabled compatibility endpoint: ChefGroep Auth (Authentik OIDC) and both `commander:read` and `commander:execute` are still required, but even an admitted caller cannot execute. Local execution remains disabled until typed actions use the central Commander policy, bounded supervision and audit; there is no subprocess or loopback executor. It rejects non-loopback request URLs, does not front `commander-gateway`, does not proxy device execution, and has `workers.dev` disabled. Any authenticated public Cloudflare ingress remains a separate ADR-0007 adapter.

### Client transports (ADR-0006 / ADR-0007)

| Client                             | MCP transport                                   | Ingress                                                                                                                |
| ---------------------------------- | ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| ChatGPT web (workspace Plugins or supported legacy app) | Streamable HTTP `POST /mcp` on the gateway      | Optional OpenAI Secure MCP Tunnel, Cloudflare Access/Tunnel, or direct HTTPS. Never vendor `mcp.desktopcommander.app`. |
| Cursor / Codex (laptop)            | stdio `mcp-compat` **or** the same HTTP gateway | Stdio is local-only compatibility. Remote HTTP uses the connect URL on `/connect`.                                     |
| Kater / Herdr / CI                 | HTTP MCP to gateway (private)                   | Compact adapter; no 30 native tools.                                                                                   |

Every `tools/call` includes `device_id`. PID is not a cross-device route key. Gateway bootstrap bind is loopback-only.

## File mutation model

Mutations use optimistic concurrency and transactional write semantics:

1. read + content hash;
2. prepare patch;
3. verify `expected_hash` and occurrence count;
4. dry-run diff;
5. persist pre-image snapshot;
6. exclusively create the temporary file in a private staging directory on the destination filesystem;
7. fsync;
8. atomic rename;
9. fsync parent directory where supported;
10. append audit event.

Conflicting writes fail instead of silently winning.
The Node compatibility writer removes its staging file and directory after
publication or a handled failure. The staging directory is owner-only; published
files retain the existing creation-mode/umask behavior.

## Search

No external ripgrep binary. CHE-213 implements embedded native recursive file/content regex search in `commanderd`. The policy/MCP layer canonicalizes and authorizes the root first, then delegates to `commanderd search-json`. The in-process Node walker exists only as a compatibility fallback when native Commander is not configured; a configured native backend fails closed rather than silently falling back on native errors.

## Snapshot and memory integration

ChefShare is the artifact/evidence plane: content-addressed file blobs, patches, manifests, execution evidence and revert material.

Brain is the semantic plane: compact statements about what happened plus stable references to snapshots/audit IDs. Do not place raw bulk output or secrets into Brain memory.

## Kater integration

Commander should appear behind Kater as an adapter/capability family or small number of composite tools. Do not expose every daemon method as a new top-level Kater tool.
