# Arena status: address

- branch: `cursor/arena-graph-address-841b`
- implementation SHA: `6b07ec008b79b2a454fc3016d5f5acd63fd47318`
- branch tip: the commit that adds this file. Its parent is the implementation SHA. Read the tip with `git rev-parse HEAD`.

## Owned paths

- `packages/gateway/src/address.mjs`
- `packages/graph/src/runtime.js`
- `packages/graph/src/index.js`
- `packages/gateway/README.md`
- `packages/graph/README.md`
- `docs/adr/ADR-0025-graph-effect-address-gate.md` (Proposed)
- `tests/graph/address-agreement.test.mjs`
- generated source-graph outputs (`docs/graph/agent-graph.json`, `docs/graph/agent-graph.html`, `wiki/Agent-Graph.md`, `wiki/Code-Graph.md`)

## Tests

- Added `tests/graph/address-agreement.test.mjs`.
- On the `npm test` glob: yes (`tests/graph/*.test.mjs`).
- Assigned gate: `node --test --test-reporter spec tests/graph/*.test.mjs tests/gateway/catalog-parity.test.mjs` — 22 pass, 0 fail.
- Also passed on this tree: `tests/gateway/*.test.mjs` (257 pass) and `node scripts/ci/check-sources.mjs`.

## Lint gaps

None. No new package module. `packages/gateway/src/address.mjs`, `packages/graph/src/runtime.js`, and `packages/graph/src/index.js` are already on the root `lint` `node --check` list. The new test is already inside the `npm test` glob.

## Alternatives considered and rejected

- Calling the async graph `walk()` from `requireDeviceAddress`. The helper stays synchronous because current callers do not await it. The walk's audit hash is not the segment decision.
- Minting `ses_default` inside the graph plan. The walk returns null when session or job is omitted. The gateway keeps the existing default.
- Removing the server `assertEffectHandoff` call. That check is the handoff (requested device unchanged, resident leaf not invoked), not a second segment implementation.
- Leaving a second PID and segment copy in the gateway and only comparing results. The copy is what can drift.

## Remaining risks

- A numeric `device_id` is not a string, so both gates still treat it as a missing device. With a truthy `pid`, the code stays `PID_ONLY_ROUTING_FORBIDDEN`. `pid: 0` still pairs the PID-only message with `MISSING_DEVICE_ID`.
- `requireDeviceAddress` now throws `GraphDenied`. Message and code match the previous plain `Error`.
- Effect tools still evaluate the segment gate twice: once for the handoff, once when the gateway mints `ses_default` and the job id. Both calls use `gateEffectAddress`.
- `docs/COMMANDER-DOCS-INDEX.md` and `docs/ARCHITECTURE.md` do not mention ADR-0025. Left for the coordinator; that index names every slice.
- ADR-0025 is Proposed. No egress was added. `commanderd` is not called. `127.0.0.1:18791` was not touched.
- This file is not merge evidence.
