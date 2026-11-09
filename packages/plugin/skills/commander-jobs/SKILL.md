---
name: commander-jobs
description: Inspect and control Commander jobs, finite owner leases and services without duplicate processes or unauthorized restarts.
---

# Job and service lifecycle

## Trigger

Use to inspect or control an existing Commander job, its owner lease, or the state of a specifically named service.

## Do not use

Do not use a PID as a routing identity, replace a job of unknown status or restart unrelated infrastructure to clear a queue.

## Inputs

- Jobs require device_id. Listing needs no job_id; session_id may narrow the list when known. For get/input/cancel, use the returned job_id and retain its returned session_id when available.
- Leases require device_id, resource_type and resource_id. Inspection with get needs no owner or duration. Acquire/renew/release require the matching owner_id; renew/release also require the returned lease_id. Use a finite ttl_ms for acquire/renew.
- Services require device_id, an explicit unit and scope.

## Procedure

1. Use machine.job action list with explicit device_id to discover jobs; no job_id is required.
   Select a returned job_id before get/input/cancel, retaining its returned session_id when available.
   Check the existing owner and live status before starting any replacement. Do not
   route by PID, blindly retry a start, or interpret a transport timeout as cancellation.
   Use input or cancel only for the user's selected job and granted capability.

2. Use machine.lease get with the device and resource identity to inspect existing ownership before a mutation.
   Use the action-specific owner, lease and duration fields to acquire, renew or release finite session/job ownership;
   never take or release another operator's lease. After reconnect, distinguish a
   persisted ledger from a surviving process: supervisor restart can mark jobs lost.

3. For machine.service, inspect status with explicit unit and scope first. Mutations
   plan by default; review the plan and obtain user approval before apply true.
   Never restart an unrelated gateway, identity service, runner or vendor daemon to
   clear a queue. Read back service state and execution receipts after an approved action.

## Pitfalls

Transport failure does not prove that a process stopped. A service plan is not an applied action, and lease ownership does not authorize unrelated jobs or units.

## Evidence gate

Read back job or service state after the action, retain the returned lifecycle identity and distinguish persisted ledger entries from confirmed live processes.

Use [verification references](references/verification.md) for source checks and the required runtime evidence.
