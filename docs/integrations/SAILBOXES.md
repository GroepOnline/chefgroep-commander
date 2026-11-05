# Sailboxes provider (initial integration)

Sail is an optional provider behind the existing Commander `TargetFabric`.
This implementation does **not** alter default routing, CI authority, the
gateway, or `commanderd`. It requires `COMMANDER_SAIL_TARGETS=1`,
`COMMANDER_SAIL_APP` and service-side `SAIL_API_KEY`. The Node 22+
`@sailresearch/sdk` dependency must be installed in the runtime image
before enabling the opt-in fabric.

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
