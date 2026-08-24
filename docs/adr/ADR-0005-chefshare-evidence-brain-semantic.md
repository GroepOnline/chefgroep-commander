# ADR-0005: ChefShare is evidence/snapshot plane; Brain is semantic/reference plane

Status: Accepted
Date: 2026-08-23
Issue: CHE-161 / CHE-168

## Context

Agents need rollback material and compact memory. Dumping megabytes of terminal output or secrets into Brain (or audit FTS) is unsafe and useless. Mixing blob storage with semantic memory creates the wrong retention and redaction policy.

## Decision

**ChefShare** (artifact/evidence):

- file pre-images, post hashes, content-addressed blobs
- patches, changed-file manifests
- execution evidence, rollback material

**Brain** (semantic/reference):

- compact statements (`az-01 deploy X succeeded`, `tests passed`)
- stable refs: `commit=`, `audit=`, `snapshot=`
- no bulk stdout, no env dumps, no secrets

Local audit uses SQLite with **application-level append-only semantics** and hash chaining (`previous_hash + canonical_event → event_hash`). SQLite itself is not “append-only”. FTS5 indexes redacted metadata/summaries only.

This lane does **not** activate production ChefShare or Brain writes.

## Consequences

- `RunResult` carries `snapshot_id` / `audit_id`, not full histories.
- Large output uses bounded windows + cursors + blob refs.
