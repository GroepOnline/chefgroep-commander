# ADR-0009: Control Contract v2 — Request Identity and Idempotency

Status: Proposed
Date: 2026-08-31
Issue: RDC control-contract cutover

## Context

Commander v1 provides fire-and-forget execution with job_id tracking but lacks:
- Request-level identity across protocol boundaries
- Safe retry semantics for duplicate calls
- Trace correlation for debugging and audit
- Parent-child linkage for nested workflows

Agents may retry failed calls (network, timeout) or intentionally request idempotency for critical operations. Current implementation either executes twice (side effects) or fails with no guidance.

## Decision

Add typed request identity to the protocol:

- `request_id`: UUID per request, stable across retries
- `trace_id`: Optional parent trace for distributed tracing
- `idempotency_key`: Client-provided key for semantic deduplication
- `parent_request_id`: Links nested calls to their origin
- `audit_correlation_id`: Cross-system audit trail pointer

**Idempotency semantics:**
- Runtime maintains bounded idempotency results (TTL per config)
- Retry with same `request_id` returns cached canonical result
- Different `idempotency_key` = new request (client controls semantic identity)
- Side-effecting mutations require explicit `idempotency_key` or idempotency mode
- Results include `from_cache: boolean` for observability

**Retention:**
- Idempotency results expire after configured TTL (default 24h)
- Sensitive data redacted from cached results
- Failed requests cache error outcome to prevent retry storms

## Consequences

- Protocol v2 requires request identity (v1 remains for compatibility)
- Runtime must maintain idempotency store (in-memory or SQLite)
- Clients must provide or accept server-generated `request_id`
- Audit trails gain correlation across devices and retries
- Duplicate execution prevented for network flake scenarios
