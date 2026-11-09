# System architecture

Consolidated from `wiki/System-Architecture.md` and `droid-wiki/overview/architecture.md`.
Source snapshot: `main@1f75f588`, version `0.3.9` (2026-11-09). This page describes the
boundary and the current composition honestly; it is not deployment or health evidence.

## Product boundary

Commander owns the deterministic execution boundary between caller intent and machine effects.

| Commander owns | Commander does not own |
| --- | --- |
| Principal and request identity | Model/provider selection |
| Capability and target policy | Natural-language planning strategy |
| Explicit device addressing | Client UI state |
| Provider-neutral target lifecycle | ChefApp-specific backend state |
| Sessions, jobs and bounded tasks | Generic CI orchestration |
| Transactional file mutation | Vendor SDK authority |
| Runtime supervision and cleanup | Prompt-based authorization |
| Structured results and audit | Implicit “run anywhere” fallback |

## Component model

This is the intended component boundary. In the current composition, the JS
gateway still hosts file transactions, screen capture, transport sessions and a
serverless control-graph runtime; `commanderd` owns the native
process/task/search/snapshot backend. Existing devices use explicit remote routing,
while `TargetFabric` owns separately provisioned targets. The diagram does not
claim every capability is already implemented inside the Rust daemon.

```mermaid
flowchart LR
  subgraph Clients
    ChatGPT
    Codex
    Pi
    Claude
    ChefApp
    OperatorWeb[Operator web]
    CI
  end

  subgraph Adapters
    HTTP[Streamable HTTP MCP]
    STDIO[stdio compatibility]
    OAI[OpenAI tunnel adapter]
    CF[Cloudflare or direct edge]
  end

  subgraph Control
    GW[commander-gateway]
    GRAPH[serverless control graph]
    POL[identity + policy]
    REG[device and adapter eligibility]
    TF[TargetFabric]
  end

  subgraph Runtime
    DAEMON[commanderd]
    JOBS[job/session supervisor]
    FILES[transactional files]
    SCREEN[screen capability]
    COMPUTER[CUA computer driver]
    AUDIT[hash-chained audit]
  end

  Clients --> Adapters --> GW
  GW --> GRAPH
  GRAPH -->|verified effect handoff| POL
  GW --> POL --> REG
  REG -->|explicit device route| DAEMON
  GW -->|target.prepare / target.execute| TF
  TF -->|provisioned target| DAEMON
  DAEMON --> JOBS
  GW --> FILES
  GW --> SCREEN
  DAEMON --> COMPUTER
  JOBS --> AUDIT
  FILES --> AUDIT
```

## Request path

1. An adapter authenticates or conveys a native caller identity.
2. The gateway normalizes it into the execution identity envelope.
3. Policy resolves effective capabilities, path/network limits and request budgets.
4. The control-graph runtime verifies an effect handoff echoes the requested
   `device_id` unchanged before a device call proceeds.
5. Durable machine work requires an explicit `device_id`; provisioning uses
   `target.prepare` and bounded sandbox commands use `target.execute`.
6. Eligibility checks lifecycle, host health, route-adapter health and required
   capabilities separately.
7. The selected runtime starts or resumes device-bound session/job state.
8. Output is retained in bounded windows with absolute cursors and optional
   content-addressed overflow references.
9. Mutations capture pre-images and audit references before reporting an applied
   effect.
10. Verification may complete asynchronously where the operation contract permits it.
11. The caller receives a structured result, not an unbounded terminal transcript.

## Implementation versus target design

| Boundary | Current evidence |
| --- | --- |
| Gateway never owns shell semantics | Execution is delegated, but `packages/gateway/src/server.mjs` composes local supervisors, lease stores and transport sessions. Stateless does not mean the process has no state. |
| Device-local runtime | `crates/commanderd/src/process.rs` and `crates/commanderd/src/runtime.rs` own native process supervision and reconciliation. Restart is not live-process migration. |
| Transactional storage | Gateway workspaces currently use the Node engine in `packages/files/src/engine.js`. The Rust snapshot library in `crates/commanderd/src/snapshot.rs` is a separate implementation, not a documented gateway snapshot RPC. |
| Control graph | `packages/graph` walks a serverless request spine inside the gateway (combo host) and an optional loopback worker; the checked-in `docs/graph/` evidence is never executed. |
| Sandboxing | `packages/policy/src/linux.js` detects kernel features but explicitly does not apply a kernel sandbox. A policy class is not containment proof. |
| Device enrollment | Keypair pairing and signed execution leases in `docs/adr/ADR-0017-device-enrollment-and-signed-execution-leases.md` remain proposed. Current forwarding supports configured bearer credentials. |

## Deployment topology

```mermaid
flowchart TB
  EXT[External or cloud client] --> EDGE[Optional ingress adapter]
  LOCAL[Local client] --> STDIO[Local stdio adapter]
  EDGE --> GW[Gateway: loopback and optional authenticated fleet bind]
  STDIO --> GW
  GW --> NET[Private target network]
  NET --> A[Device A: commanderd]
  NET --> B[Device B: commanderd]
  GW --> FABRIC[Target provider fabric]
  FABRIC --> DAYTONA[Daytona sandbox]
  FABRIC --> SPACE[SPACE / CUA target]

  classDef trust fill:#e5f2fc,stroke:#2783de,color:#2c2c2b;
  classDef runtime fill:#e8f1ec,stroke:#46a171,color:#2c2c2b;
  class GW,NET,FABRIC trust;
  class A,B,DAYTONA,SPACE runtime;
```

The target architecture allows horizontal gateway scaling with device-local
shell/process state. The current JS composition still carries local leases and
compatibility services; horizontal deployment requires those state owners to be
accounted for. Tailscale or another private route connects gateway to devices;
it is not the public client ingress. `commanderd` receives no public port from an
ingress adapter.

**Bind model:** the gateway binds loopback by default (`COMMANDER_HOST`
127.0.0.1, port 18791). An optional fleet listener (`COMMANDER_FLEET_HOST`, for
example the tailnet address) is a remote bind: it is refused unless
authentication is configured, and anonymous requests get no execution authority.
There is no unauthenticated non-loopback bind.

## Target semantics

### Existing device

An enrolled device already exists. A request naming it remains pinned to it for
the lifetime of the session. Host unavailability, revoked lifecycle, missing
capability or broken adapter causes a bounded denial.

### Provisioned target

`target.prepare` requests new compute through a provider-neutral profile.
Daytona is the first adapter; a SPACE provider (`COMMANDER_SPACE_TARGETS=1`)
adds caller-owned sandboxes whose bounded `target.execute` command path
additionally requires per-caller OAuth identity (`COMMANDER_SPACE_COMMANDS=1`).
Provider credentials remain service-side; caller arguments carry opaque
references, never raw credentials.

### Future placement

Placement can select among eligible target classes only when the caller uses a
placement-capable contract. It must not reinterpret an explicit `device_id`.
Deterministic rules should remain the default; no LLM is required.

## Data and state ownership

| State | Owner | Durability expectation |
| --- | --- | --- |
| Authentication/policy decision | Gateway and policy plane | Request/evidence scoped |
| Session identity and cwd/env overlay | Device runtime | Device-bound |
| Live process state and ring buffers | Device runtime | Lost or reconciled after supervisor restart unless explicitly persisted |
| Audit chain | Device-local audit store | Append-only semantics with verification/checkpoints |
| Large output/pre-images | Device or evidence backend | Referenced by digest/id |
| Target lifecycle | Target provider + normalized fabric record | Provider-backed, policy bounded |
| Graph walk receipts | Control-graph runtime | Hash-chained steps, source evidence only |

## Failure boundaries

- Ingress failure must not make core gateway/daemon health false.
- Host health must not imply adapter health.
- Adapter reachability must not bypass device-local authorization.
- Native backend errors must not silently fall back to a weaker compatibility path.
- Provider provisioning failure must clean up only explicitly disposable partial targets.
- An audit write failure for a privileged effect must fail closed where evidence is mandatory.
- A graph handoff that rewrites `device_id`, or a resident node offered a handler, is rejected.

## Read next

- [Design rationale](Design-Rationale.md) — decisions and rejected alternatives.
- [Execution lifecycle](Execution-Lifecycle.md) — states, waits and transactions.
- [Packages](Packages.md) — per-module implementation map.
- [Architecture spec](../ARCHITECTURE.md) — canonical design document.
