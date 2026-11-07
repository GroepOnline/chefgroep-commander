# `@chefgroep/commander-graph`

Serverless control spine for Commander. A request is a walk on this graph. The source agent graph in `docs/graph/` stays evidence and is not executable.

Most catalog nodes are serverless: they have no standing process and cost nothing while idle. Idle invocation cost is the invocation cost of every non-serverless node, and that sum is zero. Resident nodes stay a strict minority. The only resident node is `commanderd`. The runtime never starts it and never accepts a handler for it, including a non-enumerable `residentHandler`. An effect walk ends in a handoff that echoes the caller's `device_id` unchanged. A value that matches only after trimming is rejected, so the route cannot rewrite the id. Command text is rejected from own keys, non-enumerable keys, nested values, and foreign prototypes.

Two hosts run the same spine:

- `gateway` is the combo host. The existing gateway process walks the spine, then its current device path performs the handoff.
- `worker` is the serverless host (`./worker`). `GET /graph` describes the catalog. `POST /graph/plan` returns the walk, including a commanderd handoff, and does not invoke the device. The entry accepts only loopback URLs.

The graph checks explicit addressing. It does not grant capabilities, read command text, or replace host policy. Fields outside the control input are rejected so command text, environment, and secrets never enter the walk. An allowlisted source-graph module id can be visited as a control step. Any other id from that document fails closed. Each step digest covers the previous digest, so a substituted middle step changes every later digest. The resident leaf is on the chain and is not invoked.

The Worker reads at most 16 KiB of UTF-8 request bytes, including chunked or understated-length bodies, and cancels oversized streams. Invalid JSON, invalid UTF-8, and excessive input nesting fail closed. Method errors advertise the method accepted by that exact route.
