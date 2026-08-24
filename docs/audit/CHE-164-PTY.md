# CHE-164 PTY / job supervisor evidence

Issue: [CHE-164](https://linear.app/chefgroepp/issue/CHE-164/commander-m1-rewrite-process-management-as-durable-ptyjob-supervisor)

Stacked on CHE-163 (`b13a42e`, draft PR https://github.com/GroepOnline/chefgroep-commander/pull/4). Does not replace live Desktop Commander. No `node-pty`, no cargo/rustc on laptop `joep`, no writes under `~/.claude-server-commander` or `~/.desktop-commander-device`.

## Landed

| Piece | Where |
| --- | --- |
| Session + PtyJob supervisor | `packages/jobs/` |
| Wait policies `exit` / `regex` / `idle` / `timeout` | `packages/jobs/src/wait.js` |
| Process-group spawn + cancel/timeout kill | `packages/jobs/src/supervisor.js` |
| Ring buffer + absolute cursors | `packages/jobs/src/ring.js` + protocol `boundWindow` |
| mcp-compat `start_process` / read / interact | `packages/mcp-compat/src/tools/improved-process-tools.ts`, `terminal-manager.ts` |
| Local-only PID kill | `packages/mcp-compat/src/tools/process.ts` |
| `node:local` spawn env allowlist (CHE-162 leftover) | `improved-process-tools.ts` `env: buildChildEnv()` |
| Rust name stubs (no cargo on `joep`) | `crates/commanderd/src/lib.rs` |
| Wait-policy contract | `docs/protocol/v1.md` |
| Tests | `tests/jobs/` (wired into `npm test` and CI) |

File engine (`packages/files`, filesystem/edit handlers) and gateway stay out of this lane (CHE-165 / CHE-167).

## Invariants checked

- Sessions are keyed by `device_id/session_id`. Opening the same `session_id` on another `device_id` throws `AffinityError`.
- Jobs have a stable `job_id`. PID is a local attribute. A colliding PID does not rewrite the old `job_id`.
- PID lookup with a foreign `device_id` is refused (not a cross-device route).
- Child env is allowlisted; overlay is explicit. Unrelated secrets are not inherited.
- `wait=exit` + `timeout_ms` kills the full process group (`kill(-pgid)`).
- `wait=regex` / `idle` / `timeout` can return while the job keeps running; cancel still kills the group.
- MCP windows are bounded (`boundWindow` 8192 bytes) with blob refs; ring cursors are absolute.
- Restart: `forgetLiveJobs()` drops in-memory jobs; persisted cwd/env overlay reloads on the **same** device only.
- `spawn(process.execPath)` in `improved-process-tools.ts` passes `buildChildEnv()`, not inherited `process.env`.
- Isolated HOME tests refuse `.claude-server-commander` / `.desktop-commander-device`.

## Restart / reconnect semantics

Live jobs die with the supervisor process. Durable identity is `device_id/session_id` plus cwd/env overlay on that device. After a crash, callers cannot resume the session on another machine by quoting a PID. They open the same device+session (empty job table) or start a new job.

## Explicitly not in this lane

CHE-165 transactional files/search/snapshots, CHE-167 gateway transport, CHE-166 capability policy, CHE-168 Kater/ChefShare/Brain activation. No live Desktop Commander uninstall/restart.
