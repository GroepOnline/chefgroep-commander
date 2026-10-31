# Operator alpha delivery contract

This contract separates the first usable operator alpha from M4 retirement and
later product integration. It preserves the order in FOUNDATION. An alpha
endpoint or audit PR does not authorize M5.

## Alpha vs complete product

The operator alpha remains a **single trusted-operator** acceptance contract. The [Product Vision](PRODUCT-VISION.md), [Control Center UX](PRODUCT-EXPERIENCE.md) and [Delivery Gates](PRODUCT-DELIVERY.md) describe later user-visible capabilities; they do not imply multi-tenant isolation, external product availability or M5 admission. The [public grant demo](PUBLIC-PRODUCT-DEMO-GRANT.md) is a separate disposable-target deployment with its own negative tests and may not route visitors to the operator alpha.

## First usable alpha

The alpha is one isolated deployment for trusted operators. ChefGroep uses its
internal Auth owner/operator roles; execute access requires an explicit user
grant. This is a deployment policy, not a required identity provider for core
Commander. The shared alpha workspace is not a multi-tenant service.

| Requirement | Acceptance evidence |
| --- | --- |
| Durable installation | Immutable release/source/digest, dedicated device/state/workspace, boot-enabled service, actual stop/start with the same durable data, and an explicit rollback recipe. Boot configuration alone is not a reboot test. |
| Direct ChatGPT | A real developer-mode app uses the HTTPS MCP endpoint with OAuth; discovery, workspace inspection and a bounded action succeed. Local protocol tests or packaging do not establish attachment. |
| Authorization | Internal membership, exact resource/audience/plane, read and execute scopes, denial outside policy, consent, revoke and reconnect are verified. |
| Restart semantics | Idle service restart retains identity/configuration/workspace. Native-owned live jobs cannot be reattached after daemon loss; restart terminates their recorded process group and marks linked work `lost`. Terminal records persist. Live-session recovery requires a separately proven owner or checkpoint contract. |
| Useful operator view | The existing workspace card identifies device/root/commit/dirty state and refreshes from Commander. It does not pretend to be a fleet or session dashboard. |
| Operational limits | Published baseline and protected legacy workloads remain separate; unknown state is not destroyed to improve a report. |

The dated [alpha audit](audit/2026-09-15-authenticated-alpha/README.md) records
actual observations and remaining client acceptance. [ChatGPT setup](CHATGPT-APP.md)
describes the existing optional app surface. M4 still requires the vendor-off
ChatGPT/local-agent contract, executed rollback/post-rollback smoke and fleet
retirement evidence in MIGRATION and its existing issues.

## Optional status integration after the current cutover

`GroepOnline/chefgroep-status` owns the status product. Its Operations API
proposal is a possible integration seam, not evidence of a deployed Commander
adapter. Auth's application link to Status does not transfer a Commander grant.

The first adapter should project bounded, redacted Commander facts into a
read-only view: device, source/artifact/startup identity, freshness, service
health, session/job/task lifecycle, caller, policy outcome and recovery class.
Commander remains the execution owner. Status must distinguish absent, stale,
unreachable, blocked and healthy states and link an observation to its source.
A local audit query does not yet provide a cross-device event feed.

A later action/configuration slice needs the same contract for human UI, CLI and
agent callers:

- Before a session: select an explicit device/workspace and permitted profile;
  inspect effective configuration, scope, limits and recovery behavior.
- During a session: show who requests a change, its expected config revision,
  affected jobs and whether it applies immediately, on the next job, or after
  restart. A change cannot silently widen existing permissions or lose live work.
- After a session: retain a redacted operation result, resulting config revision,
  independent readback and any rollback/checkpoint reference. Show failure or
  partial completion as such.

This requires a bounded configuration API, revision/conflict semantics, actor
attribution and a Status adapter. These are not implemented by the workspace
card or the current local audit CLI. Sensitive values remain in the configured
secret store; clients receive references and policy results.

## Reuse by another organization

Keep authentication issuer/resource, ingress, device enrollment, allowed
workspaces, capability policy, provider adapters and Status destination in
configuration. Integrations must be optional and absent by default. Preserve
explicit device addressing and the same validation for all clients.

Before offering shared access to another organization, prove resource ownership
and isolation for durable jobs, audit and workspaces, as well as separate grants,
revocation and lifecycle limits. OAuth session binding alone is insufficient.
The current package generator accepts an endpoint but still publishes ChefGroep
presentation metadata; neutral branding is a separate packaging change.

Preserving interactive work through a control-plane restart may eventually need
a separately durable session owner. That design is outside this M4 cutover.
Herdr's tested surviving-server reconnect contract is not arbitrary PID adoption
and does not establish volatile-shell survival through server restart or reboot.
