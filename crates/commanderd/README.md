# crates/commanderd

Device-local execution daemon. Introduced after M0.

CHE-201 turns this into a real Cargo crate. The `joep` laptop keeps its local Cargo guard; compile/test runs on approved Rust-capable fleet/CI runners. No production port bind. No `node-pty`. This crate has no OpenAI dependency and must not grow one: OpenAI Secure MCP Tunnel is an optional ingress adapter in front of `commander-gateway` (ADR-0007), never a `commanderd` library or public inbound port.

## CHE-203 — native process ownership

`src/process.rs` now owns a native Linux process supervisor with process groups, bounded stdout/stderr rings, stdin, wait policies, cancellation and ledger updates. `commanderd run-json` is the first compatibility seam: when the gateway is explicitly configured with a native binary, `machine.run` policy/session preparation remains in Node but the target child PID is spawned and supervised by `commanderd`.

The default Node `JobSupervisor` remains as compatibility fallback. When a persistent native state path is configured, `machine.task` uses `commanderd supervise-json` for `run/start/status/cancel`; the agent child is native-owned and restart is fail-closed. Node remains the policy/session adapter during this transition. CHE-197 additionally retains native search convergence.

```text
PtyJob { device_id, session_id, job_id, pid?, pgid? }
WaitPolicy { Exit, Regex, Idle, Timeout }
OutputRing { stdout_cursor, stderr_cursor, cap }
SessionOverlay { cwd, env_keys }  // values never cross the protocol edge
```

Restart: in-memory jobs die with the process. Durable session identity (cwd / env overlay) does not move to another `device_id`. PID collision does not migrate a `job_id`.

CHE-163 audit API this daemon will call (Node bootstrap in `packages/audit/`):

```text
AuditStore.append(event) -> { audit_id, event_hash, seq }
AuditStore.verify_chain()
AuditStore.checkpoint() -> { seq, event_seq, event_hash }
```

Events are hash-chained at the application layer. SQLite is not append-only. FTS5 is redacted metadata only. No daemon public bind in this lane.

## Files, search and snapshot seams

`src/search.rs` is the embedded first-party search engine from CHE-213. `commanderd search-json` executes recursive file/content search without an external `rg` binary. The mcp-compat `SearchManager` validates the root against `allowedDirectories` before delegating to native search when `COMMANDER_COMMANDERD_BIN` is configured; its Node walker is compatibility fallback only.

`src/snapshot.rs` implements the `NativeSnapshotStore` library exported through `commanderd::snapshot` (CHE-165). It stores content-addressed pre-images and snapshot metadata, supports full and selective revert, checks for conflicting file changes, and records recovery snapshots for revert operations. The gateway's snapshot and atomic-write path remains the Node implementation in `packages/files/`, using `snapshot_id` and `files_changed` as the compatibility protocol fields.
