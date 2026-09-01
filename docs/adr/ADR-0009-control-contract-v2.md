# ADR-0009: Control Contract v2 — Request Identity and Idempotency

Status: Accepted — Slice A
Date: 2026-08-31
Issue: RDC control-contract cutover

## Context

Commander protocol-v1 execution envelopes already provide device/session/job identity, but the agent-facing control boundary has no request-level identity. Network retries can therefore execute the same side effect twice, and audit/debugging cannot correlate nested requests cleanly.

Control-contract v2 is introduced incrementally. Slice A adds request identity and retry semantics at the MCP/gateway boundary while preserving protocol-v1 `RunResult` compatibility. Later slices may introduce a protocol-v2 execution envelope when argv-native execution and the expanded job lifecycle land.

## Decision

`machine.run` accepts five optional correlation fields:

- `request_id`: stable request identity; generated server-side when omitted.
- `trace_id`: optional distributed trace identity.
- `idempotency_key`: client-controlled semantic retry identity.
- `parent_request_id`: optional parent request identity.
- `audit_correlation_id`: optional cross-system audit pointer.

The MCP tool result exposes these under `_meta.request_identity` together with `from_cache` and `cache_redacted`. The protocol-v1 `structuredContent` envelope stays unchanged.

## Idempotency semantics

- If `idempotency_key` is present it is the semantic cache identity; otherwise `request_id` is used.
- Correlation fields are excluded from the semantic fingerprint. Tool name and non-identity arguments are included.
- Reusing an identity with the same fingerprint returns the canonical cached result and does not execute again.
- Reusing an identity with a different fingerprint fails closed with `IDEMPOTENCY_CONFLICT`.
- Invalid identity values fail before execution.
- Calls that omit both client identities get a server-generated `request_id`; this gives observability but cannot deduplicate a response lost before the client learns that id. Clients needing safe retries must send `request_id` or `idempotency_key`.

## Retention and restart

- Default TTL: 24 hours.
- Default bound: 1024 entries.
- Persistent deployments store the ledger beside other Commander runtime state.
- Raw idempotency keys are hashed before persistence.
- In-process cache hits return the original result.
- Persisted results remove MCP text content and redact stdout/stderr plus credential-shaped fields. After restart a duplicate remains non-executing but may return redacted cached output with `cache_redacted=true`.
- Malformed persisted idempotency state fails closed during runtime construction; it is never silently reset.

## Consequences

- Safe retry semantics now exist without changing protocol-v1 result shape.
- Restart does not cause duplicate execution for a known identity.
- Persisted cache material is intentionally less complete than the in-memory canonical result to avoid turning the idempotency ledger into a secret/output archive.
- Slice B can add argv-native execution without changing these identity rules.
