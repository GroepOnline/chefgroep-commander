# System architecture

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
gateway still hosts file transactions and screen capture; `commanderd` owns the
native process/task/search backend. Existing devices use explicit remote routing,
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
    POL[identity + policy]
    REG[device and adapter eligibility]
    TF[TargetFabric]
  end

  subgraph Runtime
    DAEMON[commanderd]
    JOBS[job/session supervisor]
    FILES[transactional files]
    SCREEN[screen capability]
    AUDIT[hash-chained audit]
  end

  Clients --> Adapters --> GW
  GW --> POL --> REG
  REG -->|explicit device route| DAEMON
  GW -->|target.prepare| TF
  TF -->|provisioned target| DAEMON
  DAEMON --> JOBS
  GW --> FILES
  GW --> SCREEN
  JOBS --> AUDIT
  FILES --> AUDIT
```

## Request path

1. An adapter authenticates or conveys a native caller identity.
2. The gateway normalizes it into the execution identity envelope.
3. Policy resolves effective capabilities, path/network limits and request budgets.
4. Durable machine work requires an explicit `device_id`; provisioning uses `target.prepare`.
5. Eligibility checks lifecycle, host health, route-adapter health and required capabilities separately.
6. The selected runtime starts or resumes device-bound session/job state.
7. Output is retained in bounded windows with absolute cursors and optional content-addressed overflow references.
8. Mutations capture pre-images and audit references before reporting an applied effect.
9. Verification may complete asynchronously where the operation contract permits it.
10. The caller receives a structured result, not an unbounded terminal transcript.

## Deployment topology

```mermaid
flowchart TB
  EXT[External or cloud client] --> EDGE[Optional ingress adapter]
  LOCAL[Local client] --> STDIO[Local stdio adapter]
  EDGE --> GW[Gateway: loopback/private service]
  STDIO --> GW
  GW --> NET[Private target network]
  NET --> A[Device A: commanderd]
  NET --> B[Device B: commanderd]
  GW --> FABRIC[Target provider fabric]
  FABRIC --> DAYTONA[Daytona sandbox]

  classDef trust fill:#e5f2fc,stroke:#2783de,color:#2c2c2b;
  classDef runtime fill:#e8f1ec,stroke:#46a171,color:#2c2c2b;
  class GW,NET,FABRIC trust;
  class A,B,DAYTONA runtime;
```

The target architecture allows horizontal gateway scaling with device-local shell/process state. The current JS composition still carries local leases and compatibility services; horizontal deployment requires those state owners to be accounted for. Tailscale or another private route connects gateway to devices; it is not the public client ingress. `commanderd` receives no public port from an ingress adapter.

## Target semantics

### Existing device

An enrolled device already exists. A request naming it remains pinned to it for the lifetime of the session. Host unavailability, revoked lifecycle, missing capability or broken adapter causes a bounded denial.

### Provisioned target

`target.prepare` requests new compute through a provider-neutral profile. Daytona is the first adapter. Provider credentials remain service-side; caller arguments carry opaque references, never raw credentials.

### Future placement

Placement can select among eligible target classes only when the caller uses a placement-capable contract. It must not reinterpret an explicit `device_id`. Deterministic rules should remain the default; no LLM is required.

## Data and state ownership

| State | Owner | Durability expectation |
| --- | --- | --- |
| Authentication/policy decision | Gateway and policy plane | Request/evidence scoped |
| Session identity and cwd/env overlay | Device runtime | Device-bound |
| Live process state and ring buffers | Device runtime | Lost or reconciled after supervisor restart unless explicitly persisted |
| Audit chain | Device-local audit store | Append-only semantics with verification/checkpoints |
| Large output/pre-images | Device or evidence backend | Referenced by digest/id |
| Target lifecycle | Target provider + normalized fabric record | Provider-backed, policy bounded |

## Failure boundaries

- Ingress failure must not make core gateway/daemon health false.
- Host health must not imply adapter health.
- Adapter reachability must not bypass device-local authorization.
- Native backend errors must not silently fall back to a weaker compatibility path.
- Provider provisioning failure must clean up only explicitly disposable partial targets.
- An audit write failure for a privileged effect must fail closed where evidence is mandatory.
