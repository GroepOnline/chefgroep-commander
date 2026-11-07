# Arena receipt baker

- Branch: `cursor/arena-graph-receipt-841b`
- HEAD: the commit that adds this file (read `git rev-parse HEAD` on this branch after push)
- Shape: optional local plan receipt

## Owned paths

- `packages/graph/src/receipt.js`
- `packages/graph/src/runtime.js`
- `packages/graph/src/index.js`
- `packages/graph/README.md`
- `docs/adr/ADR-0025-local-plan-receipt.md` (Status: Proposed)
- `tests/graph/receipt.test.mjs`
- `STATUS.md`

## Tests

- Added `tests/graph/receipt.test.mjs`.
- `tests/graph/*.test.mjs` is already on the root `npm test` glob. 14 passing via `node --test --test-reporter spec tests/graph/*.test.mjs`.
- Gateway combo test still passes with no `receiptDir`.

## Lint gaps

- `packages/graph/src/receipt.js` is not in the root `package.json` `lint` `node --check` list. `node --check packages/graph/src/receipt.js` passes locally. Coordinator needs to add that path. Baker did not edit `package.json` scripts or `.husky/`.

## Alternatives rejected

- A new serverless catalog node for the receipt. The writer is a local append after the plan exists, and a walk without `receiptDir` does not use it.
- Putting `receipt_dir` on the walk input. That would widen the closed field set. The directory is a runtime option instead.
- Copying the raw walk input into the JSONL line. The line is built from `operation`, `device_id`, `decision`, and `audit_sha256` only.

## Risks

- A configured `receiptDir` that cannot be appended fails the walk after the plan is computed.
- The receipt file is caller-local and is not an audit chain. It stores the plan audit hash, not a new hash over the line.
- Receipt append follows a symlink at `plan-receipts.jsonl` if the caller planted one.
- Full `npm test` and root lint were not the baker gate. Pre-push may still run them.
