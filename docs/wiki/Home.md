# ChefGroep Commander Wiki

**Consolidated edition (2026-11-09).** This tree merges the former `wiki/` core
pages and the generated `droid-wiki/` snapshot into one canonical wiki layer,
updated to `main@1f75f588` and product version **0.3.9**. The dated
[19 September 2026 research snapshot](2026-09-19-Research-Index.md) is preserved
as history, not current fleet status.

[Source-generated agent and CI graph](../../wiki/Agent-Graph.md) ·
[Source-generated module graph](../../wiki/Code-Graph.md) ·
[Interactive offline explorer](../graph/agent-graph.html). Generated outputs are
checked in CI and refreshed via review PRs, never silently pushed to protected
main.

Commander is ChefGroep's first-party, model-agnostic execution substrate. It
provides one governed boundary for identity, policy, explicit target selection,
jobs/tasks, filesystem changes, runtime execution and audit across ChatGPT,
Codex, Pi, Claude, ChefApp, the operator web surface, CI and future clients.

## Read by intent

| Intent | Start here | Then |
| --- | --- | --- |
| Understand the product boundary | [System architecture](System-Architecture.md) | [Design rationale](Design-Rationale.md) |
| Set up a checkout and run checks | [Getting started](Getting-Started.md) | [Development](Development.md) |
| Integrate a client or adapter | [API](API.md) | [Execution lifecycle](Execution-Lifecycle.md) |
| Find a workflow | [Features](Features.md) | [Packages](Packages.md) |
| Review security | [Security and policy](Security-and-Policy.md) | [Reference: configuration](Reference-Configuration.md) |
| Operate or release Commander | [Operations and evidence](Operations-and-Evidence.md) | [Deployment](Deployment.md) |
| Look up a term or wire shape | [Glossary](Glossary.md) | [Reference](Reference.md) |
| See dated research evidence | [2026-09-19 research index](2026-09-19-Research-Index.md) | [Evidence ledger](2026-09-19-Evidence-Ledger.md) |

## Stable invariants

1. **One execution substrate.** Clients and adapters do not receive divergent execution backends.
2. **Model-neutral core.** Models may plan above Commander; no model is required inside Commander.
3. **Prompt is intent, not authority.** Identity, capabilities and policy decide what may execute.
4. **Explicit target remains explicit.** An unavailable `device_id` fails visibly; it is not silently moved.
5. **Provider is not architecture.** Daytona and SPACE are optional target providers for separately provisioned compute.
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

## Documentation classes

- **Snapshot pages** state a date and SHA. They are not timeless truth.
- **Reference pages** describe stable contracts and invariants.
- **Runbooks** describe procedures and observable failure modes.
- **ADRs** record decisions, alternatives and consequences.
- **Generated views** such as the code graph must state their extraction method and limits.

## Canonical repository documents

This wiki is an orientation layer, not a competing source of truth. Deep details
remain in [`README.md`](../../README.md),
[`docs/ARCHITECTURE.md`](../ARCHITECTURE.md),
[`docs/OPERATING-MODEL.md`](../OPERATING-MODEL.md),
[`docs/SECURITY.md`](../SECURITY.md), [`docs/ROADMAP.md`](../ROADMAP.md),
[`docs/protocol/v1.md`](../protocol/v1.md), [`docs/RELEASE.md`](../RELEASE.md),
[`docs/CANARY.md`](../CANARY.md) and [`docs/adr/`](../adr/). The repository
[documentation map](../COMMANDER-DOCS-INDEX.md) indexes the full `docs/` set.
