# Arena status: source

## Identity

- branch: `cursor/arena-graph-source-841b`
- code HEAD: `09e8339d92359510afbf3f8521a9215d06c24ea0`
- worktree: `/agent/repos/worktrees/chefgroep-commander/arena-graph-source`
- this file is committed on top of that code HEAD

## Paths

- `packages/graph/src/catalog.js`
- `packages/graph/src/project.js`
- `packages/graph/src/runtime.js`
- `packages/graph/src/index.js`
- `packages/graph/README.md`
- `tests/graph/runtime.test.mjs`
- `tests/graph/worker.test.mjs`
- `tests/graph/gateway-combo.test.mjs`
- `docs/adr/ADR-0025-source-graph-control-allowlist.md` (Proposed)
- `docs/adr/ADR-0024-serverless-graph-control-plane.md` (related pointer only)
- `docs/ARCHITECTURE.md`
- `docs/graph/README.md`
- `docs/COMMANDER-DOCS-INDEX.md`
- `CONCEPTS.md`
- `AGENTS.md`
- generated graph fingerprint outputs: `docs/graph/agent-graph.json`, `docs/graph/agent-graph.html`, `wiki/Agent-Graph.md`, `wiki/Code-Graph.md`

## Tests

`node --test --test-reporter spec tests/graph/*.test.mjs` — 15 passed, 0 failed.

`tests/graph/*.test.mjs` is already on the root `npm test` glob (`test:graph` too). No new test file outside that glob.

Also run before the status commit: `node --check` on the five `packages/graph/src` modules, `npm run typecheck`, `npm run lint`, `node scripts/check-version-sync.mjs`, `node scripts/generate-agent-graph.mjs --check`.

Pushing `ec3a1aa917ee742bb5e6d4e2ae552f8c9f1b3a45` ran the hook's full `npm test` (see Risks). Result: 1511 tests, 1510 pass, 1 skipped, 0 fail, `duration_ms` 215380. Graph cases inside that suite passed, including the unknown source-graph node rejection. That evidence is for that SHA. A later commit needs its own hook run.

The unknown-node test loads `docs/graph/agent-graph.json` and fails if any node outside the allowlist is accepted as an operation or as `source_route`.

## Lint gaps

None. No new module. `packages/graph/src/{catalog,index,project,runtime}.js` and `worker.mjs` are already on the root `lint` `node --check` list. `package.json` was not edited.

## Behavior

Allowlisted source nodes, and the only ones a walk may visit:

- `module:packages/graph`
- `module:packages/policy`
- `module:packages/protocol`
- `module:packages/audit`

`projectSourceGraph` keeps the document at `authority: false` and `executable: false`. The allowlisted projection is `control.executable: true` and `control.authority: false`. The remainder is `authority: false` and `executable: false`.

An allowlisted id may be an operation (settles, no device, no `commanderd`) or `source_route` on a catalog operation. Any other source-graph id used as an operation or `source_route` throws `GRAPH_SOURCE_NODE_REJECTED`. Effects still require explicit `device_id`, still reject command text, and still hand off to `commanderd` with `resident_invoked: false`. A source-node operation cannot carry a device address. Runtime `source_graph_authority` stays false. No fetch and no public bind. The worker entry stays loopback-only.

## Alternatives rejected

- Treating the whole source document as executable, or following its edges. Those edges are import evidence, not live calls.
- Allowlisting `module:crates/commanderd`. That is the resident leaf.
- Allowlisting `module:packages/gateway`. The gateway is the standing combo host.
- Allowlisting ingress, the OpenAI tunnel, or `mcp-cloudflare`. Those are network adapters.
- Allowlisting `tool:machine.*` or jobs, files, targets, tasks, and execution modules. Device effects stay catalog operations plus the commanderd handoff.
- Loading `agent-graph.json` inside the worker on each request. The allowlist is code. The projection test binds it to the committed document.
- Using a source node id as `device_id`. Segment rules reject it, and the route still echoes the caller device.

## Risks

- ADR-0025 is Proposed. ADR-0024 remains the accepted decision that the source document is not execution authority. This branch implements the proposed exception.
- The allowlist is hand-maintained. A missing or renamed module fails `projectSourceGraph` closed until the list is updated on purpose.
- Visiting `module:packages/audit` does not open the audit store. The id can be misread as persistence.
- `source_route` does not replace `device_id`. It is still a caller-supplied field and must stay on the closed input set.
- Pre-push widens to the full Node suite when `package.json` is in the diff against `origin/main`. `scripts/prepush.mjs` `focusedTests` returns null for that manifest. The parent combo commit changes `package.json`, so this branch cannot push on the graph suite alone. The full suite passed on `ec3a1aa917ee742bb5e6d4e2ae552f8c9f1b3a45`.
- `node_modules` in this worktree is a local symlink and is not part of the commit.
