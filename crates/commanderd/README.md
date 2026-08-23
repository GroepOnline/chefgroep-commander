# crates/commanderd

Device-local execution daemon. Introduced after M0.

Do not compile this crate on laptop `joep` during bootstrap. No production port bind. No `node-pty`.

## CHE-164 — PTY / job supervisor (Node bootstrap)

Live implementation: `packages/jobs/` (`child_process` + process groups). These Rust names are stubs for the later daemon.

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

Events are hash-chained at the application layer. SQLite is not append-only. FTS5 is redacted metadata only. No daemon bind or cargo build in this lane.
