# ADR-0025: Effect handoff requires an injected policy allow

Status: Proposed
Date: 2026-11-07
Amends: ADR-0024
Related: ADR-0003

## Context

ADR-0024 records the policy step as a deferral: the graph does not grant capabilities, and authority stays with the host. An effect walk still reaches the commanderd handoff when the caller passes no decision. That is a fail-open handoff. `blockedCommands` remains a UX hint (ADR-0003) and cannot become the gate that closes it.

The gateway combo already constructs a host `Policy` and enforces it after the handoff. Anonymous loopback `machine.run` depends on that order. Screenshot and service calls also pass the graph before their own host checks.

## Decision

An effect walk on `packages/graph` requires an injected policy decision before handoff.

- The only import of `packages/policy` from the graph is `packages/graph/src/policy-adapter.js`.
- The adapter builds a throwaway `Policy` from the decision's class and capability list. It does not call `Policy.sandboxed`, `Policy.forMcp`, or `Policy.trusted`, so an omitted decision does not gain a default exec grant.
- `policy_decision.decision` must be the string `allow`. Anything else, including a missing decision, fails closed with `GRAPH_POLICY_REQUIRED`. A decision `Policy` rejects, including a `secrets.use` capability, fails closed with `GRAPH_POLICY_DENIED`. The error text does not echo the capability.
- The adapter does not read command text and does not accept a command-string denylist field. A top-level `capabilities` array is not a grant.
- Control walks (`graph.describe`, `graph.plan`, `machine.devices`) and `describe()` stay allowed without a decision. Explicit `device_id` rules and the resident-handler rejection stay.
- The plan stores `allow` and a capability count. It does not store command text, environment, or secret names. The adapter performs no egress.
- The gateway call site copies the host policy it already holds (`class` and non-secret capabilities) and sets `decision: 'allow'`. That is the existing host policy, not a new client grant. Host enforcement still runs after the handoff, so anonymous loopback `machine.run` keeps its current results.

## Consequences

- Direct `walk`, `assertEffectHandoff`, and `POST /graph/plan` callers must pass an explicit allow or the effect stops before handoff.
- A gateway whose host policy lacks `process.exec` still hands off and then returns the existing `POLICY_DENIED`. The graph does not replace that later check.
- ADR-0024's sentence that the policy step only records host deferral is amended by this decision. This ADR stays Proposed until review.
