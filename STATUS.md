# Arena graph-ingress baker STATUS

## Branch and HEAD

- Branch: `cursor/arena-graph-ingress-841b`
- HEAD: `e6530173afda50d386d07e50589ca998b09d21f2`

## Owned paths touched

- `packages/graph/src/catalog.js`
- `packages/graph/src/runtime.js`
- `packages/graph/src/index.js`
- `packages/graph/README.md`
- `packages/gateway/src/server.mjs` (graph handoff `ingress: 'http'`)
- `tests/graph/runtime.test.mjs`
- `tests/graph/worker.test.mjs`
- `docs/adr/ADR-0025-serverless-graph-ingress-kinds.md` (Proposed)

## Tests

Gate run:

```bash
node --test --test-reporter spec tests/graph/*.test.mjs
```

- 14 passing (added ingress spine and unknown-ingress cases in `runtime.test.mjs`; worker plan asserts `ingress_worker`).
- `tests/graph/*.test.mjs` is **not** on the root `npm test` glob until the coordinator wires it (pre-existing gap).

## Lint gaps (coordinator)

- `packages/graph/src/*.js` and `packages/graph/src/worker.mjs` are already on the root `lint` `node --check` list; no new entrypoints.
- Root `package.json` `test` glob still omits `tests/graph/` (coordinator).

## Alternatives rejected

- **Single mutable `ingress` node**: does not record which transport admitted the walk.
- **Importing `packages/ingress` registry inside `packages/graph`**: would couple the serverless catalog to optional adapters that dial the network.
- **Requiring explicit `ingress` on every call with no host default**: would break existing gateway/worker tests and duplicate host knowledge at every call site.

## Remaining risks

- Coordinator merge must reconcile ADR-0024 “six serverless nodes” wording with eight nodes and three ingress kinds.
- `mcp-compat` stdio path does not yet pass `ingress: 'stdio'` into `assertEffectHandoff`; graph defaults on gateway remain `http` until that lane wires it.
