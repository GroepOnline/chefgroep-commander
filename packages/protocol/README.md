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

## Addressing

```text
<device_id>/<session_id>/<job_id>
```

A purely numeric address (a PID) is invalid. Segments must start with a letter. Cross-device routing by PID is forbidden.

## Result envelope

Large output is not copied unbounded into model context. The envelope keeps a bounded window (default 8192 bytes, tail), an absolute byte cursor, and a `sha256:` blob ref when truncated.

## Runtime

Zero npm dependencies. Node `>=22.13`. Tests import this package by relative path; no install step.
