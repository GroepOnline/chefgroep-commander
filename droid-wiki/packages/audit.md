# Audit

## Purpose

Audit persists a local hash-chained event history and a searchable index of redacted metadata. It uses Node SQLite with FTS5, not a hosted logging service.

## Data flow

`AuditStore` in `packages/audit/src/store.js` validates events, stores canonical JSON and joins each event to the previous hash. `packages/audit/src/schema.sql` defines events, blobs, checkpoints and metadata. Triggers reject normal UPDATE/DELETE operations against event, blob and checkpoint records.

The event hash is SHA-256 of the prior hash, a newline and canonical event bytes. Chain verification detects inconsistent records. Checkpoints record a chain head; these local records are not an independently signed remote trust anchor.

FTS5 indexes event IDs, type, action, status and redacted summaries. It does not index raw standard streams or environment values. `packages/audit/src/redact.js` rejects forbidden keys and redacts known patterns; producers must still avoid sensitive payloads.

## Modification

Keep schema, append validation and tamper tests aligned. Preserve fail-closed write behavior and isolated audit paths. `scripts/audit-executions.mjs` is the read/query CLI for execution evidence.

See [evidence](evidence.md), [monitoring](../how-to-monitor.md) and [data models](../reference/data-models.md).

## Key source files

| File | Purpose |
| --- | --- |
| `packages/audit/src/store.js` | Append, query and chain verification |
| `packages/audit/src/schema.sql` | SQLite schema, FTS5 and triggers |
| `packages/audit/src/redact.js` | Forbidden fields and text redaction |
| `tests/audit/tamper.test.mjs` | Tamper detection regression |

## Scope and history

4 source files and 8 external audit test files; file ratio 2.00. See [measurement limits](../by-the-numbers.md).
