# Arena spine status

- branch: `cursor/arena-graph-spine-841b`
- base_sha: `5092ce549eb3b10f9c6f7cfd1340a0a664ea88cf`
- head_sha: recorded in the follow-up commit that names the implementation commit. A commit cannot embed its own id.

## Owned paths

- `packages/graph/README.md`
- `packages/graph/src/catalog.js`
- `packages/graph/src/project.js`
- `packages/graph/src/runtime.js`
- `tests/graph/gateway-combo.test.mjs`
- `tests/graph/runtime.test.mjs`
- `tests/graph/worker.test.mjs`
- `docs/graph/agent-graph.json`
- `docs/graph/agent-graph.html`
- `wiki/Agent-Graph.md`
- `wiki/Code-Graph.md`
- `STATUS.md`

The graph outputs change only `input_sha256`. Source edits are generator inputs. The source agent graph stays non-executable evidence.

## Tests

Added and tightened in `tests/graph/` (already on the root `npm test` glob as `tests/graph/*.test.mjs`, and on `npm run test:graph`):

- resident nodes are a strict minority, and a forged resident majority fails `GRAPH_SPINE_REJECTED`
- idle invocation cost is derived and must be 0, including a forged resident invocation cost
- `residentHandler` is rejected and not called, including a non-enumerable handler and any other function option
- command text is rejected for a non-enumerable `command`, a foreign prototype, and a nested command value
- `device_id` is echoed exactly; a trimmed rewrite and a forged step rewrite fail `GRAPH_REROUTE_FORBIDDEN`
- missing device stays `MISSING_DEVICE_ID`; PID-only, including pid `0` and `pid:9`, stays `PID_ONLY_ROUTING_FORBIDDEN`
- projecting the source agent graph forces `executable: false` even when the document says `executable: true`

Focused run: `node --test --test-reporter spec tests/graph/*.test.mjs` (19 passing). Full `npm test` was not run.

## Lint

No gap. No new module. `packages/graph/src/catalog.js`, `runtime.js`, `project.js`, `index.js`, and `worker.mjs` are already on the `node --check` lint list. `package.json` was not edited.

## Alternatives considered and rejected

- A second catalog, or turning `docs/graph/agent-graph.json` into operations.
- Hardcoding `idle_invocation_cost: 0` so a resident invocation cost could still publish 0.
- Trimming `device_id` and treating the trimmed value as the requested route.
- Ignoring a non-enumerable `residentHandler` or a function passed under another option name.
- A new `.mjs` module. That would be invisible to lint, and `package.json` is outside this baker's edits.
- Egress, telemetry, or a public bind. The worker entry stays loopback-only.
- Editing `packages/gateway/src/address.mjs`. The combo tool path already asks the graph first.

## Remaining risks

- `requireDeviceAddress` still trims `device_id` and still treats pid `0` as missing when something calls it without the graph. `machine.*` on the combo host hits the graph first, so pid `0` returns `PID_ONLY_ROUTING_FORBIDDEN` there.
- Padded `session_id` and `job_id` now fail `INVALID_ADDRESS` instead of being trimmed into a different segment.
- Any residency other than `serverless` counts toward the resident minority and toward idle invocation cost.
- This file cannot contain the SHA of the commit that adds the final SHA line. The pushed tip is `git rev-parse HEAD` on this branch.
