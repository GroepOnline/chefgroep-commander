# crates/commanderd

Device-local execution daemon. Introduced after M0.

CHE-201 turns this into a real Cargo crate. The `joep` laptop keeps its local Cargo guard; compile/test runs on approved Rust-capable fleet/CI runners. No production port bind. No `node-pty`. This crate has no OpenAI dependency and must not grow one: OpenAI Secure MCP Tunnel is an optional ingress adapter in front of `commander-gateway` (ADR-0007), never a `commanderd` library or public inbound port.

## CHE-164 — PTY / job supervisor (Node bootstrap)

Live process ownership is still `packages/jobs/` (`child_process` + process groups), but native runtime state/reconciliation now starts here. CHE-197 completes process/search ownership.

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

## CHE-165 files / search (transitional seams)

`src/search.rs` and `src/snapshot.rs` name the future native APIs.

- **Search** stays TRANSITIONAL in-process Node (`packages/mcp-compat/src/search-manager.ts`) until platform/CI builds this crate. No `@vscode/ripgrep`, no `rg` binary. Do not delete the JS fallback.
- **Snapshots / atomic writes** currently run in `packages/files/` (Node). This crate will take them over with the same protocol fields (`snapshot_id`, `files_changed`).
