---
name: commander-targets
description: Prepare and use an authorized ephemeral Commander target with opaque secret references, budgets and explicit provider scope.
---

# Ephemeral targets

Use only target tools actually advertised by the connected gateway. They are
optional and absent without an approved target fabric. Do not fabricate provider
availability, profiles, snapshots or browser/desktop permissions.

Confirm provider, supported profile, explicit request identity, finite ttl_minutes,
disposable flag and workspace/budget requirements before target.prepare. Pass only
opaque secret_refs allowed by the deployment; never put provider credentials in
arguments, plugin files or child environments. Read the returned target identity,
readiness and lease before routing work. Discover subsequent target tool schemas
rather than inventing lifecycle actions. Clean up only the owned disposable target.

Target preparation is not permission to expose a device daemon publicly, bypass
approval, access another tenant or alter runner infrastructure. Report provider
and quota failures without borrowing a different product's trust boundary.
