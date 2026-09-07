# `@chefgroep/commander-protocol`

Versioned, implementation-independent types shared by MCP adapters, `commander-gateway`, and `commanderd`.

Schema: **v1** (`chefgroep.commander.protocol.v1`). JSON schema: [`schema/v1.json`](schema/v1.json). Narrative: [`docs/protocol/v1.md`](../../docs/protocol/v1.md).

## Types

| Type | Role |
| --- | --- |
| `Device` | One machine running `commanderd`. |
| `Session` | Bound to exactly one device for its lifetime. Carries `env_keys`, never env values. |
| `Job` | Bound to one session/device. `pid` is a local attribute only. |
| `Address` | `device_id/session_id/job_id`. PID-only routes are rejected. |
| `RunRequest` | Deterministic `machine.run` input. Requires device + session. |
| `RunResult` | Structured envelope: bounded stdout/stderr windows, cursors, blob refs, `snapshot_id`, `audit_id`. |
| `ExecutionIdentityEnvelope` | Cross-surface principal, issuer/plane, tenant/namespace, effective authorization, credential metadata and request/audit correlation. Never carries secrets. |

## Addressing

```text
<device_id>/<session_id>/<job_id>
```

A purely numeric address (a PID) is invalid. Segments must start with a letter. Cross-device routing by PID is forbidden.

## Result envelope

Large output is not copied unbounded into model context. The envelope keeps a bounded window (default 8192 bytes, tail), an absolute byte cursor, and a `sha256:` blob ref when truncated.

## Runtime

Zero npm dependencies. Node `>=22.13`. Tests import this package by relative path; no install step.

## Execution identity

`ExecutionIdentityEnvelope` is the protocol-level identity/evidence contract shared by ChatGPT, Codex, Cursor, `commander-gateway`, and future execution runtimes. It does not authenticate a user itself. Adapters translate their native identity into this envelope after authentication and policy evaluation.

Required evidence includes an explicit principal, issuer + identity plane, effective authorization decision, capability set, and request identity. Tenant/namespace and credential/grant references may be null when not applicable, but their fields are always present. Secret-bearing fields are rejected; adapters must also keep credential values out of otherwise valid metadata strings. This is a metadata validator, not a secret detector or authenticator.

The envelope is fail-closed: unknown fields are rejected instead of silently widening authority. `executionIdentityDigest()` gives a canonical sha256 digest suitable for durable evidence and joins across audit/checkpoint systems. It requires an existing request ID; normalize once before hashing generated identities. Normalized and JSON-round-tripped envelopes are accepted without changing their identity.
