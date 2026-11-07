# ADR-0025: Pure route eligibility on the serverless graph

Status: Proposed
Date: 2026-11-07

## Context

ADR-0024 walks an effect to a handoff that echoes the caller's `device_id`. That echo proves the graph did not substitute a device. It does not say whether the named device is eligible to receive the handoff. Eligibility that selects a host, reads the network, or treats a missing `device_id` as a placement request would break the explicit-address rule.

## Decision

The route step calls a pure function injected on the graph runtime.

- The default returns `eligible` for any explicit non-PID `device_id` the address step already accepted.
- A caller-supplied verdict of `ineligible` (the string, or `{ eligible: false }` / `{ result: 'ineligible' }`) fails the walk with `DEVICE_INELIGIBLE` before the route handoff and before the resident `commanderd` step.
- A verdict that names a different `device_id` fails with `GRAPH_REROUTE_FORBIDDEN`. The function's return value is not a new route.
- Omitted `device_id` still fails with `MISSING_DEVICE_ID`. The eligibility function is not called.
- A second device field on the input stays `GRAPH_INPUT_REJECTED`.
- The function is synchronous. It does not fetch, resolve DNS, or open a socket. The graph still does not invoke `commanderd`.

## Consequences

- Gateway and Worker walks share one fail-closed eligibility point.
- Default behavior of an explicit device remains a handoff plan with `resident_invoked: false`.
- Host policy and device inventory stay outside this function. This ADR does not admit a network eligibility service.
