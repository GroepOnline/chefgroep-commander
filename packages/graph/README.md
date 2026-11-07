# `@chefgroep/commander-graph`

Serverless control spine for Commander. A request is a walk on this graph. The source agent graph in `docs/graph/` stays non-authoritative. An allowlist of its node ids may be visited as serverless control steps (ADR-0025, Proposed). The rest of that document has `authority: false` and is not executable.

Most catalog nodes are serverless: they have no standing process and cost nothing while idle. The only resident node is `commanderd`. The runtime never starts it and never accepts a handler for it. An effect walk ends in a handoff that names the caller's `device_id` unchanged.

Two hosts run the same spine:

- `gateway` is the combo host. The existing gateway process walks the spine, then its current device path performs the handoff.
- `worker` is the serverless host (`./worker`). `GET /graph` describes the catalog. `POST /graph/plan` returns the walk, including a commanderd handoff, and does not invoke the device. The entry accepts only loopback URLs.

The graph checks explicit addressing. It does not grant capabilities, read command text, or replace host policy. Fields outside the control input are rejected so command text, environment, and secrets never enter the walk.

`projectSourceGraph` reads a `chefgroep.agent-graph/v1` document. The executable projection is only `module:packages/graph`, `module:packages/policy`, `module:packages/protocol`, and `module:packages/audit`. Each of those steps is serverless, has no device effect, and does not call the named package. Using any other source-graph node as an operation or as `source_route` throws `GRAPH_SOURCE_NODE_REJECTED`. An allowlisted operation cannot carry a device address. An effect still requires `device_id` and still ends in a commanderd handoff that does not invoke the resident leaf.
