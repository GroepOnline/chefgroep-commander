# ChefGroep Commander Wiki

## Full-source forensic edition (19 September 2026)

[Source-generated agent and CI graph](Agent-Graph) · [Source-generated module graph](Code-Graph) · [Interactive offline explorer](../docs/graph/agent-graph.html). Generated outputs are checked in CI and refreshed via review PRs, never silently pushed to protected main.

[**Open the current research index**](2026-09-19-Research-Index): an exact-commit architecture/operations investigation and reproducible Desktop Commander code provenance study. This updates the research baseline to `main@221e360ae77a62e6a8cb512041564a171dea8745`; the original 11 September wiki page below is preserved as a historical snapshot, not today's fleet status. Vendor-off CHE-199 and rollout CHE-200 are **not complete**.


> **Source snapshot — 2026-09-11.** Core architecture and imports were inspected at `main@54c9d9f` (source version `0.2.2`). GitHub lists a published `v0.2.2` release. Neither source nor publication proves installation, fleet health or vendor retirement. The repository foundation reconciliation records the branch recovery separately.

Commander is ChefGroep's first-party, model-agnostic execution substrate. It provides one governed boundary for identity, policy, explicit target selection, jobs/tasks, filesystem changes, runtime execution and audit across ChatGPT, Codex, Pi, Claude, ChefApp, CI and future clients.

## Read by intent

| Intent | Start here | Then |
| --- | --- | --- |
| Understand the product boundary | [Architecture](System-Architecture) | [Design rationale](Design-Rationale) |
| Integrate a client or adapter | [Architecture](System-Architecture#request-path) | [Execution lifecycle](Execution-Lifecycle) |
| Review security | [Security and policy](Security-and-Policy) | [Operations and evidence](Operations-and-Evidence) |
| Operate or release Commander | [Operations and evidence](Operations-and-Evidence) | [Improvement plan](Improvement-Plan) |
| Understand the repository | [Code graph](Code-Graph) | [Architecture](System-Architecture) |

## Stable invariants

1. **One execution substrate.** Clients and adapters do not receive divergent execution backends.
2. **Model-neutral core.** Models may plan above Commander; no model is required inside Commander.
3. **Prompt is intent, not authority.** Identity, capabilities and policy decide what may execute.
4. **Explicit target remains explicit.** An unavailable `device_id` fails visibly; it is not silently moved.
5. **Provider is not architecture.** Daytona is one optional target provider for separately provisioned compute.
6. **Transport is not semantics.** HTTP MCP, stdio and ingress tunnels terminate on the same request contract.
7. **Applied is not verified.** Execution, verification, compensation and rollback are distinct states.
8. **Merged is not released, deployed or healthy.** Each transition needs separate, SHA-bound evidence.
9. **Evidence is part of correctness.** Privileged effects must be attributable without retaining secrets.
10. **Standalone core.** ChefFactory, Brain, ChefShare, Kater and Herdr integrate through explicit seams.

## Authority matrix

| Question | Authority |
| --- | --- |
| What code is merged? | GitHub `main` at an exact commit SHA |
| What checks apply? | GitHub workflow definitions and exact-head check runs |
| What release exists? | Immutable tag/release, artifact digest and provenance |
| What is deployed? | Activated-release evidence from the target |
| What is healthy now? | Fresh gateway, adapter and daemon evidence |
| Why is the system designed this way? | Architecture docs and accepted ADRs |
| What work remains? | GitHub Issues/PRs and the canonical external execution tracker where used |

## System graph

```mermaid
flowchart TB
  C[Clients and harnesses] --> P[Optional planning or orchestration]
  P --> I[Ingress and compatibility adapters]
  I --> G[commander-gateway]
  G --> ID[Identity and policy]
  ID --> X[Jobs, tasks and execution coordinator]
  X --> T[Target fabric]
  T --> D[Explicit enrolled device]
  T --> S[Provisioned sandbox]
  D --> R[commanderd and host runtime]
  S --> R
  R --> E[Structured result and evidence]
  E --> C
  E -. artifact references .-> CS[ChefShare extension]
  E -. semantic references .-> B[Brain extension]
```

## Documentation classes

- **Snapshot pages** state a date and SHA. They are not timeless truth.
- **Reference pages** describe stable contracts and invariants.
- **Runbooks** describe procedures and observable failure modes.
- **ADRs** record decisions, alternatives and consequences.
- **Generated views** such as the code graph must state their extraction method and limits.

## Canonical repository documents

This wiki is an orientation layer, not a competing source of truth. Deep details remain in `README.md`, `docs/ARCHITECTURE.md`, `docs/OPERATING-MODEL.md`, `docs/SECURITY.md`, `docs/ROADMAP.md`, `docs/protocol/v1.md`, `docs/RELEASE.md`, `docs/CANARY.md` and `docs/adr/`.
