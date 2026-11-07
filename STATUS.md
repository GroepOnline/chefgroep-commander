# Arena baker STATUS — graph worker

## Branch and SHA

- Branch: `cursor/arena-graph-worker-841b`
- HEAD: `ed1dfd7747897c2ecb935f0900c3abc8aec3e254`

## Owned paths touched

- `packages/mcp-cloudflare/src/server.mjs` — delegate loopback `/graph` and `/graph/plan` to `packages/graph/src/worker.mjs` `graphFetch`.
- `STATUS.md` (this file)

## Tests

Ran (focused gate):

```bash
node --test --test-reporter spec tests/graph/*.test.mjs tests/ingress/mcp-cloudflare.test.mjs
```

- 35 tests, 0 failures.
- No new test files. Existing graph and ingress suites cover planner deny rules and Cloudflare invariants.
- Graph and ingress tests are already on the root `npm test` glob.

## Lint

- `node --check packages/mcp-cloudflare/src/server.mjs` — pass.
- No new modules outside the existing `lint` list.

## Alternatives rejected

- **Duplicate graph routing in `server.mjs`** — reuse `graphFetch` so gateway and worker share one planner/runtime spine.
- **Widen mcp-cloudflare loopback host set to `::1`** — out of slice; wrangler dev binds `127.0.0.1`; graph worker accepts `::1` when called directly.

## Remaining risks

- **IPv6 loopback via Cloudflare worker URL** — outer `isLoopbackRequest` only allows `127.0.0.1` and `localhost`, so `[::1]` hits 403 before `graphFetch` (direct `graphFetch` still allows `::1`).
- **Cross-package import** — `mcp-cloudflare` now imports `packages/graph`; wrangler bundle must include that tree at deploy time (coordinator-owned deploy wiring not in this slice).
