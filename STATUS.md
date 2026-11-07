# STATUS

## Branch

`cursor/arena-graph-policy-841b`

## Head

Implementation commit: `81c259259c865631514fd315d41209d76385ba3c`

This file is a following commit on that implementation. The branch tip is `git rev-parse HEAD` after this STATUS commit. The tip adds only this file.

## Paths

- `packages/graph/src/policy-adapter.js` (new pure adapter; only graph import of `packages/policy`)
- `packages/graph/src/runtime.js`
- `packages/graph/src/index.js`
- `packages/graph/README.md`
- `packages/gateway/src/server.mjs` (handoff copies the existing host policy)
- `docs/adr/ADR-0025-graph-injected-policy-decision.md` (Proposed; amends ADR-0024)
- `tests/graph/runtime.test.mjs`
- `tests/graph/worker.test.mjs`
- `tests/graph/gateway-combo.test.mjs`
- Generated with the commit: `docs/graph/agent-graph.json`, `docs/graph/agent-graph.dot`, `docs/graph/agent-graph.html`, `wiki/Agent-Graph.md`, `wiki/Code-Graph.md`

## Tests

- `node --test --test-reporter spec tests/graph/*.test.mjs` — 15 pass, 0 fail. These files are already on the root `npm test` glob (`tests/graph/*.test.mjs`). No test-glob gap.
- `node --test --test-reporter spec tests/gateway/*.test.mjs` — 257 pass, 0 fail. Extra check because the gateway handoff call site changed. Not a full `npm test`.
- `node scripts/ci/check-sources.mjs` passed during the implementation commit (389 files, including the new adapter).

## Lint gaps

`packages/graph/src/policy-adapter.js` was missing from root `scripts.lint`. This branch already differs from `main` in `package.json`, so pre-push widens to full `npm test`, and `tests/ci/lint-coverage.test.mjs` rejects that missing path. A follow-up commit sets `scripts.lint` to `buildCanonicalLintScript` output, which adds only `node --check 'packages/graph/src/policy-adapter.js'` in sorted order. No other script changed. That edit is the coordinator wiring the baker wall would normally leave open; it is recorded here because the hook cannot push without it.

## Rejected alternatives

- Leave the effect walk as `deferred-to-host` when no decision is present. That still hands off with no allow.
- Treat `blockedCommands` or command text as the allow/deny boundary.
- Call `Policy.sandboxed`, `Policy.forMcp`, or `Policy.trusted` when the caller omits a decision. Those factories install default grants.
- Require a per-tool capability match inside the graph before every gateway effect. That would replace later `POLICY_DENIED`, screenshot auth, and service checks. The gateway instead passes the policy it already holds.
- Leave the gateway call site unchanged and test only a stricter helper. The call site can pass the existing host policy without asking the anonymous client for a new grant.

## Risks

- An explicit `decision: "allow"` with an empty capability list is enough for a direct effect handoff. The adapter records a count of zero and does not invent `process.exec`. It also does not require a specific capability kind. Host enforcement after the gateway handoff is unchanged, so a host policy without `process.exec` still returns `POLICY_DENIED` later.
- `hostHandoffDecision` sets `allow` for any existing sandboxed or trusted host policy. It copies that policy's capabilities, skips `secrets.use`, and does not read the command denylist.
- ADR-0024 still says the policy step only records host deferral. ADR-0025 amends that and stays Proposed.
- The first pre-push ran full `npm test` because `package.json` differs from `main`. It failed lint-coverage on the new adapter, timed out `tests/deploy/canary-runtime-collector.test.mjs` at 15s under that load, and could not import `@modelcontextprotocol/server` until `packages/mcp-cloudflare/node_modules` was symlinked from the main checkout. Isolated reruns of those three files passed (51 tests). The canary timeout was load, not a handoff hang.
