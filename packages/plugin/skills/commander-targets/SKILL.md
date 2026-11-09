---
name: commander-targets
description: Prepare and use an authorized ephemeral Commander target with opaque secret references, budgets and explicit provider scope.
---

# Ephemeral targets

## Trigger

Use when a connected Commander gateway advertises target tools and the user needs an authorized ephemeral execution target.

## Do not use

Do not use if the deployment has no approved target fabric, or to borrow another tenant, product or provider trust boundary.

## Inputs

Require advertised provider/profile, request_id, name, finite ttl_minutes, disposable choice, workspace requirements and an approved budget. Use only deployment-allowed opaque secret_refs and pass only fields advertised by the selected tool.

## Procedure

1. Use only target tools actually advertised by the connected gateway. They are
   optional and absent without an approved target fabric. Do not fabricate provider
   availability, profiles, snapshots or browser/desktop permissions.

2. Confirm provider, supported profile, request_id, name, finite ttl_minutes,
   disposable flag and workspace/budget requirements before target.prepare. Pass only
   opaque secret_refs allowed by the deployment; never put provider credentials in
   arguments, plugin files or child environments. Read the returned target_id, state,
   capabilities, provider_ref and evidence before routing work. Record a lease or expiry
   only if the deployment actually returns it. Discover subsequent target tool schemas
   rather than inventing lifecycle actions. Clean up only the owned disposable target.

## Pitfalls

Target preparation is not permission to expose a device daemon publicly, bypass
approval, access another tenant or alter runner infrastructure. Report provider
and quota failures without borrowing a different product's trust boundary.

## Evidence gate

Record the returned target_id, state, capabilities, provider_ref and evidence; record lease or expiry only when actually returned. Preparation success does not establish that the user task ran or that cleanup completed.

Use [verification references](references/verification.md) for source checks and the required runtime evidence.
