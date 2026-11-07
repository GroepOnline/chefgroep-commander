# Arena status: graph invocation budget

- Branch: `cursor/arena-graph-budget-841b`
- Behavior commit: `911fc516bd67d44bfa8fc61153f762eb5b473fb0`
- This file is the following commit. The pushed tip is that STATUS commit, not the behavior commit above.

## Owned paths

- `packages/graph/src/runtime.js`
- `packages/graph/README.md`
- `tests/graph/runtime.test.mjs`
- `tests/graph/worker.test.mjs`
- `docs/adr/ADR-0025-graph-invocation-budget.md` (Status: Proposed)
- `docs/COMMANDER-DOCS-INDEX.md` (one row for ADR-0025)
- Generated agent-graph fingerprint outputs, because the runtime and tests are graph inputs

## Tests

Added coverage in `tests/graph/runtime.test.mjs` and `tests/graph/worker.test.mjs`.

Those files are already on the root `npm test` glob (`tests/graph/*.test.mjs`) and on `test:graph`. No package.json edit.

Gate run: `node --test --test-reporter spec tests/graph/*.test.mjs` — 16 pass, 0 fail. A budget of 1 rejects `machine.run` with `GRAPH_BUDGET_EXCEEDED` on both `walk` and `assertEffectHandoff`, and the worker plan returns 400 without `status: handoff`. A budget equal to the serverless cost (6) still hands off while `standing_cost` stays 1. Idle invocation cost stays 0.

## Lint gaps

None. No new module. `packages/graph/src/runtime.js` and `packages/graph/src/worker.mjs` are already on the `lint` `node --check` list.

## Egress

No new network path. The budget is a local integer compare. The worker entry still has no outbound fetch. Device execution is not started.

## Alternatives rejected

- Charging `standing_cost` against `invocation_budget`. The resident leaf would then fail a budget that exactly covers the serverless steps.
- Applying the budget before `device_id` and PID checks. Those codes have to stay when a budget is also present.
- Returning a handoff plan with a denied status. The walk throws before the resident step is appended.
- Threading `invocation_budget` through gateway MCP tool arguments. The gateway call omits it, which is the compatibility path.
- A new module for the check. That would need a lint-list change this baker cannot make.

## Remaining risks

- Gateway `tools/call` still does not pass `invocation_budget`, so MCP effects stay uncapped until a caller supplies the field on `walk` or `POST /graph/plan`.
- The budget counts catalog invocation units. It is not CPU time or a provider bill.
- ADR-0025 stays Proposed until review.
- An over-budget walk still hashes its audit envelope before throwing. The hash is not returned and is not stored.
- `GRAPH_INPUT_REJECTED` covers both a malformed budget and a forbidden field. The message distinguishes them.
