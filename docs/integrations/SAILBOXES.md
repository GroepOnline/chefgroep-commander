# Sailboxes provider (initial integration)

Sail is an optional provider behind the existing Commander `TargetFabric`.
This implementation does **not** alter default routing, CI authority, the
gateway, or `commanderd`. It requires `COMMANDER_SAIL_TARGETS=1`,
`COMMANDER_SAIL_APP` and service-side `SAIL_API_KEY`. The Node 22+
`@sailresearch/sdk@0.17.2` dependency must be installed in the runtime image
before enabling the opt-in fabric. `COMMANDER_SAIL_APP` is an existing app name; the adapter resolves its ID with `App.find(..., { mintIfMissing: false })` and never creates an app.

Initial scope: explicitly disposable `ci` targets, stable provider identity,
bounded argv command execution, status, pause/resume and termination.
Requests for repositories, bootstrap, secret grants, browser profiles,
snapshots or fork fail closed. Sail's API does not prove Commander
`commanderd` readiness; no compatibility claims are made.

No production gateway route or live Sailbox is enabled by this change.
Before rollout: verify Sail account access, enforce network/egress policy,
idempotent reconciliation, durable session binding and real Sailbox lifecycle
against a fresh exact-head CI build. Never place Sail API keys in MCP calls,
logs, artifacts or PR descriptions.

## Verified adapter contract

Reviewed against the published 0.17.2 package and [official TypeScript reference](https://docs.sailresearch.com/reference/typescript-sdk) on 2026-11-07. Name lookup uses a one-item page scoped to the resolved app; ID/status use the public SDK accessors. Creation sends the canonical TTL as maxLifetimeSeconds and reads back identity, running state and expiration before admitting a target. Failed verification attempts termination; ambiguous creation or failed cleanup blocks same-name retries in this provider instance. Cross-process/restart reconciliation remains a rollout prerequisite.

Commands share a 64 KiB byte budget across stdout/stderr, preserve split UTF-8, have a 30-second default deadline (maximum five minutes), and request a server-side timeout. Overflow, deadline, stream and result failures cancel the process; every handle is closed. Lifecycle success is read back instead of assumed.

The tests exercise the public SDK shape without credentials or paid resources. They are adapter evidence, not live Sailbox acceptance.
