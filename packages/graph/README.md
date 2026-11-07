# `@chefgroep/commander-graph`

Serverless control spine for Commander. A request is a walk on this graph. The source agent graph in `docs/graph/` stays evidence and is not executable.

Most catalog nodes are serverless: they have no standing process and cost nothing while idle. The only resident node is `commanderd`. The runtime never starts it and never accepts a handler for it. An effect walk ends in a handoff that names the caller's `device_id` unchanged.

Two hosts run the same spine:

- `gateway` is the combo host. The existing gateway process walks the spine, then its current device path performs the handoff.
- `worker` is the serverless host (`./worker`). `GET /graph` describes the catalog. `POST /graph/plan` returns the walk, including a commanderd handoff, and does not invoke the device. The entry accepts only loopback URLs.

The graph checks explicit addressing. It does not grant capabilities, read command text, or replace host policy. Fields outside the control input are rejected so command text, environment, and secrets never enter the walk.

Route eligibility is a pure function injected on the runtime. The default answers eligible for the explicit `device_id` the address step already accepted. An `ineligible` verdict fails the walk with `DEVICE_INELIGIBLE` before handoff. The function cannot substitute another device, cannot read the network, and is not consulted when `device_id` is omitted.
