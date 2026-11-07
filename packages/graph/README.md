# `@chefgroep/commander-graph`

Serverless control spine for Commander. A request is a walk on this graph. The source agent graph in `docs/graph/` stays evidence and is not executable.

Most catalog nodes are serverless: they have no standing process and cost nothing while idle. The only resident node is `commanderd`. The runtime never starts it and never accepts a handler for it. An effect walk ends in a handoff that names the caller's `device_id` unchanged.

Two hosts run the same spine:

- `gateway` is the combo host. The existing gateway process walks the spine, then its current device path performs the handoff.
- `worker` is the serverless host (`./worker`). `GET /graph` describes the catalog. `POST /graph/plan` returns the walk, including a commanderd handoff when the body carries an explicit policy allow, and does not invoke the device. The entry accepts only loopback URLs.

An effect walk hands off only after `policy_decision.decision` is `allow`. `src/policy-adapter.js` checks that decision with a throwaway `Policy` from `@chefgroep/commander-policy`. Omitting the allow fails closed with `GRAPH_POLICY_REQUIRED`. The adapter does not install `Policy.sandboxed`, `Policy.forMcp`, or `Policy.trusted` defaults, does not read command text, and does not treat a command-string denylist as authorization. A top-level `capabilities` list is not a grant. Control walks, including `graph.describe` and `machine.devices`, stay allowed without a decision.

The gateway combo host copies the policy it already holds into that decision, so anonymous loopback `machine.run` keeps the current host enforcement order. The plan records `allow` and a capability count. Command text, secret names, and environment stay out of the plan. `POST /graph/plan` follows the same rule.
