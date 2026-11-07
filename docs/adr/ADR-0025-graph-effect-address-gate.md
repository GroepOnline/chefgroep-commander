# ADR-0025: Graph is the only effect-address segment gate

Status: Proposed
Date: 2026-11-07

## Context

ADR-0024 walks an effect call on the serverless graph before the gateway builds an address. The walk and `requireDeviceAddress` each implemented the PID-only and segment checks. Two copies can accept a PID-shaped `device_id` on one path and reject it on the other.

Callers already observe two defaults that the walk does not mint: an omitted `session_id` becomes `ses_default`, and an omitted `job_id` becomes a new `job_` id. `commanderd` is the resident leaf. The graph hands off to it and does not call it.

## Decision

- `packages/graph` exports `gateEffectAddress`. Effect walks use it. `requireDeviceAddress` calls it and does not keep a second PID or segment implementation.
- A missing device and a PID-only route keep today's messages and codes: `MISSING_DEVICE_ID` and `PID_ONLY_ROUTING_FORBIDDEN`. A PID-shaped `device_id` string stays `INVALID_ADDRESS` with the protocol segment message.
- Session and job defaults stay in the gateway helper, unchanged: `ses_default` and `newId('job')`. The walk still returns null for an omitted session or job.
- The resident leaf stays uninvoked. The address gate performs no outbound fetch.

## Consequences

- Gateway address acceptance and graph address acceptance share one segment decision. A test fails when they disagree on a PID-shaped `device_id`.
- Changing segment rules means changing the graph gate.
- This ADR is Proposed until review. It does not authorize a public Worker deployment, an egress path, or a fleet migration.
