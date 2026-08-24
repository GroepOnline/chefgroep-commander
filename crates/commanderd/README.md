# crates/commanderd

Device-local execution daemon. Introduced after M0.

Do not compile this crate on laptop `joep` during bootstrap. No production port bind.

CHE-163 audit API this daemon will call (Node bootstrap in `packages/audit/`):

```text
AuditStore.append(event) -> { audit_id, event_hash, seq }
AuditStore.verify_chain()
AuditStore.checkpoint() -> { seq, event_seq, event_hash }
```

Events are hash-chained at the application layer. SQLite is not append-only. FTS5 is redacted metadata only. No daemon bind or cargo build in this lane.

