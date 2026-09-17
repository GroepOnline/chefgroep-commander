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

## Implementation status

CHE-193's first slice adds runtime-validated, content-addressed `EvidenceRef`
identifiers and bounded, secret-rejecting `BrainStatement` summaries. A pure
builder maps existing truncated RunResult stdout/stderr blob refs into these
types without copying output. The references remain identifiers after an
ephemeral target is destroyed.

Production ChefShare uploads and Brain writes remain off; this slice adds no
network client or MCP tool.

## Consequences

- `RunResult` carries `snapshot_id` / `audit_id`, not full histories.
- Large output uses bounded windows + cursors + blob refs.
