# `@chefgroep/commander-audit`

Local SQLite audit/event store for Commander.

**SQLite itself is not append-only.** Application triggers reject `UPDATE`/`DELETE` on `events`, and every row is hash-chained:

```text
event_hash = sha256(previous_hash + "\n" + canonical_event)
```

A bit-flip of `canonical_json` or `event_hash` is detected by `AuditStore.verifyChain()` / `verifyCheckpoint()`.

## FTS5

`events_fts` indexes redacted metadata and summaries only (`type`, `action`, `status`, `redacted_summary`, ids). It does **not** index stdout, stderr, env values, or secrets. Overflow bytes live in `blobs` (write-once, not FTS).

## Paths

Tests and adapters must pass an isolated tmp dir. The store refuses to write under `~/.claude-server-commander` or `~/.desktop-commander-device`.

Uses `node:sqlite` (Node `>=22.13`). No native addons.

`commanderd` will call `append` / `verifyChain` / `checkpoint` later (CHE-164+). This package is the Node bootstrap of that API.
