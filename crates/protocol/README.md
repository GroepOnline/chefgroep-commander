# crates/protocol

Source-only Rust stubs for Commander protocol v1 (`chefgroep.commander.protocol.v1`).

The TypeScript/JS implementation in `packages/protocol/` is authoritative for CHE-163. These structs exist so `commanderd` can share names later. **Do not `cargo build` / `clippy` on laptop `joep`.**

See `docs/protocol/v1.md` and `packages/protocol/schema/v1.json`.

## Types

- `Device`, `Session`, `Job`
- `Address` (`device_id/session_id/job_id`) — PID is not a route key
- `RunRequest`, `RunResult` (bounded windows, cursors, blob refs, `snapshot_id`, `audit_id`)

## Audit API the daemon will call (CHE-163 contract, not implemented here)

```text
AuditStore.append(event) -> { audit_id, event_hash, seq }
AuditStore.verify_chain()
AuditStore.checkpoint() -> { seq, event_seq, event_hash }
```

Events are hash-chained at the application layer. SQLite is not append-only.
