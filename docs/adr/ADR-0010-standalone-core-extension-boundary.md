# ADR-0010: Standalone core and extension boundary

## Status

Accepted.

## Context

Commander is used inside ChefGroep, but its execution model is useful independently of ChefFactory, Brain, ChefShare, Kater, Herdr and any single AI client or infrastructure provider. Existing code already keeps the primary protocol, gateway, jobs, files, policy, audit and daemon boundaries mostly independent. Some M5 composition code still contains ChefGroep-specific repository allowlists and a concrete ChefFactory workload-grant helper. If those assumptions spread into core contracts, Commander becomes harder to self-host, publish as open source, or operate as a separate hosted product.

## Decision

Commander uses four extension classes:

1. **Core** owns universal execution semantics: principal/authority, target identity, sessions/jobs/tasks, policy/budgets, files, audit/evidence references, gateway contracts and `commanderd` runtime behavior.
2. **Providers** implement target lifecycle behind stable provider-neutral contracts. Provider credentials and provider-specific IDs remain behind that boundary.
3. **Ingress/adapters** normalize client/transport framing onto the canonical Commander request contract. They do not own policy, job state or target semantics.
4. **Extensions/integrations** consume stable Commander events/contracts for product-specific behavior. ChefFactory orchestration, Brain semantic events, ChefShare evidence storage, Kater routing and Herdr UX belong here.

The core must run without ChefGroep services installed. ChefGroep-specific components may depend on Commander; Commander core must not depend on them. ChefGroep dogfoods the same core used by external/self-hosted deployments.

Organization policy is configuration or an injected policy seam. A secure deployment may allow only one GitHub organization, but `GroepOnline` is not a universal protocol invariant. Likewise, private repository credentials are obtained through a workload-grant broker interface; the current ChefFactory helper is one concrete broker, not the core contract. Generalization must preserve fail-closed behavior rather than broadening access by default.

## Placement rule

When adding functionality, classify it before implementation:

- universal execution invariant -> core;
- target lifecycle/capabilities -> provider;
- client/protocol transport -> ingress/adapter;
- organization/product behavior -> extension.

A change that cannot fit one category cleanly requires an ADR before merging.

## Distribution consequences

This boundary permits three compositions without forks:

- **standalone/self-hosted Commander**: core + selected ingress + selected providers;
- **ChefGroep deployment**: standalone core + ChefFactory/Brain/ChefShare/Kater/Herdr extensions;
- **future hosted Commander control plane**: same protocol/gateway/daemon with tenant, enrollment, billing and hosted policy services layered above rather than embedded in `commanderd`.

Public multi-tenant SaaS remains a separate product concern and is not implied by this ADR.

## Follow-up

Implementation tracking: CHE-243.

- replace hard-coded GroepOnline repository validation in generic target code with injected/configured repository policy;
- keep `CommandWorkloadGrantBroker` as a concrete ChefGroep composition and define the broker contract independently;
- add tests proving core startup/execution with all ChefGroep extensions absent;
- document package/distribution boundaries before an OSS or hosted release;
- prevent new ChefGroep-specific imports in core through architecture/convergence checks.
