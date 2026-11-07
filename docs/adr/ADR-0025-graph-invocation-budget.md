# ADR-0025: Invocation budget on the serverless graph walk

Status: Proposed
Date: 2026-11-07

## Context

ADR-0024 prices six serverless catalog nodes at one invocation each and prices `commanderd` as a standing resident cost with an invocation cost of zero. A walk reports that sum, and idle cost stays zero, but nothing stops a caller from asking for a walk whose serverless cost is larger than the isolate or gateway call is willing to spend. Charging the resident standing cost against that limit would reject a walk because the daemon already exists, which is the cost the graph does not own.

## Decision

- Walk input may include `invocation_budget`, a non-negative integer. Omitting it, or sending null, preserves today's walk, including `assertEffectHandoff` from the gateway.
- The budget is compared with the walk's `invocation_cost`. That sum is the serverless steps. The resident step contributes its `standing_cost` and an invocation cost of zero.
- When `invocation_cost` would exceed the budget, the walk throws `GraphDenied` with `GRAPH_BUDGET_EXCEEDED` and does not return a handoff plan. `assertEffectHandoff` therefore does not hand off.
- A plan that completes reports `standing_cost` separately from `invocation_cost`. Standing cost is not added to the budget comparison. Idle invocation cost remains 0.
- A budget does not relax addressing. Missing `device_id`, PID-only routes, resident handlers, and command-text fields still fail with their existing codes. The budget check runs only after those refusals.
- The worker plan entry accepts the same field. It still does not fetch outbound and still does not invoke `commanderd`.

## Consequences

- A caller can cap a control or effect walk without a second policy engine.
- An effect walk whose serverless cost is 6 does not fit in a budget of 1, and a budget equal to that serverless cost still fits while the standing cost stays 1.
- Gateway tool calls that do not pass `invocation_budget` keep the current handoff.
- This ADR does not start a device, open a public Worker route, or add egress.
