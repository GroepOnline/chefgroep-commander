# Arena status: graph walk hash chain

- branch: `cursor/arena-graph-audit-841b`
- behavior SHA: `2e6ff0d344b2d986e87f13a234d64d741706e866`
- base: `5092ce549eb3b10f9c6f7cfd1340a0a664ea88cf` (`cursor/serverless-graph-combo-841b`)
- tip: the commit that adds this file. Its parent is the behavior SHA. Score the branch tip.

## Paths

- `packages/graph/src/runtime.js`
- `packages/graph/src/index.js`
- `packages/graph/README.md`
- `tests/graph/chain.test.mjs`
- `tests/graph/worker.test.mjs`
- `docs/adr/ADR-0025-graph-walk-hash-chain.md` (Status: Proposed)
- regenerated fingerprints: `docs/graph/agent-graph.json`, `docs/graph/agent-graph.html`, `wiki/Agent-Graph.md`, `wiki/Code-Graph.md`

## Tests

- Gate: `node --test --test-reporter spec tests/graph/*.test.mjs` — 16 pass, 0 fail.
- New: `tests/graph/chain.test.mjs`.
- `tests/graph/*.test.mjs` is already on the root `npm test` glob. Full `npm test` was not run.
- A walk whose step digest omits `previous` fails `each step digest depends on the previous digest and the closed audit fields`.

## Lint gaps

- No new package module. `packages/graph/src/runtime.js`, `index.js`, and `worker.mjs` are already on `npm run lint`.
- `tests/graph/chain.test.mjs` is not on that `node --check` list. The other `tests/graph/*.test.mjs` files are not either. `npm run typecheck` (`scripts/ci/check-sources.mjs`) did check the new test. Root `package.json` was not edited.

## Rejected alternatives

- `packages/protocol` `chainHash`, because it imports `node:crypto` and the Worker entry would load it.
- Hashing the whole step object, because `principal_id` and capability counts would enter the chain.
- One trailing digest only, because a middle step could not be shown to depend on the previous step.

## Risks

- `audit_sha256` is now the audit step's chain digest. It no longer covers `principal_id`, schema, or leaf. `chain_head` on an effect walk is the later, uninvoked `commanderd` step.
- Step objects still echo `principal_id` and `capability_count`. Those values are outside the preimage.
- ADR-0025 is Proposed. It does not admit public Worker ingress and does not invoke resident `commanderd`.
- No egress was added. Device id rules are unchanged.
