# Data models

Commander separates route identity, request identity, mutable ownership and evidence identity. Reusing one identifier for another purpose creates cross-device or stale-state bugs.

## Wire contracts

| Model | Key fields and source |
| --- | --- |
| Address | device_id/session_id/job_id; `packages/protocol/src/address.js`. |
| Session | Device binding, cwd, environment key names, owner; `packages/protocol/src/envelope.js`. Values are not public metadata. |
| RunResult | Status/exit code, bounded stdout/stderr, absolute byte cursors, duration, address and evidence IDs; `packages/protocol/src/envelope.js`. |
| ScreenshotResult | Device identity, PNG metadata, local file reference and SHA-256 reference; separate from a job result. |
| Request identity | request_id, trace_id, idempotency_key, parent_request_id, audit_correlation_id; `packages/protocol/src/request-identity.js`. |
| Execution identity | Principal, authentication plane, scope, resolved authorization, credential references and request correlation; `packages/protocol/src/execution-identity.js`. |

`packages/protocol/schema/v1.json` is the wire schema. `crates/protocol/src/lib.rs` contains native stubs, not full generated parity. A content digest identifies bytes; it does not provide an HTTP download location.

## Durable state

- Runtime ledgers: device-scoped session/job/task records, validated by `packages/jobs/src/runtime-ledger-schema.js` and the native runtime in `crates/commanderd/src/runtime.rs`.
- Retry store: identity/fingerprint/result state in `packages/jobs/src/idempotency-store.js`.
- Control leases: owner, resource, expiry and lease identity in `packages/jobs/src/lease-registry.js`.
- Workspace identity: Git state fingerprint and workspace ID in `packages/files/src/workspace-guard.js`.
- Snapshots: per-file pre/post hashes and blob references in `packages/files/src/snapshot.js` and `crates/commanderd/src/snapshot.rs`.
- Audit: strict events, blobs, checkpoints and meta tables plus redacted external-content FTS5 in `packages/audit/src/schema.sql`.

## Operations and targets

`packages/execution/src/model.js` defines side-effect classes, dependency requirements, verification policy and rollback mode. Applied, verified, unknown, tainted and rollback verification states are distinct.

`packages/targets/src/placement.js` separates persistent/warm/ephemeral placement classes, lifecycle, freshness and capability intersection. `packages/targets/src/placement-lease.js` reserves capacity; this is not the same lease table as workspace ownership.

`packages/evidence/src/index.js` validates typed digest references and bounded semantic statements. It rejects payload fields and secret-like content instead of accepting arbitrary metadata.

See [protocol](../packages/protocol.md), [execution](../packages/execution.md) and [audit](../packages/audit.md).
