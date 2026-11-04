---
name: commander-jobs
description: Inspect and control Commander jobs, finite owner leases and services without duplicate processes or unauthorized restarts.
---

# Job and service lifecycle

Use machine.job action list/get with explicit device_id and returned session_id/job_id.
Check the existing owner and live status before starting any replacement. Do not
route by PID, blindly retry a start, or interpret a transport timeout as cancellation.
Use input or cancel only for the user's selected job and granted capability.

Use machine.lease to inspect, acquire, renew or release finite session/job ownership;
never take or release another operator's lease. After reconnect, distinguish a
persisted ledger from a surviving process: supervisor restart can mark jobs lost.

For machine.service, inspect status with explicit unit and scope first. Mutations
plan by default; review the plan and obtain user approval before apply true.
Never restart an unrelated gateway, identity service, runner or vendor daemon to
clear a queue. Read back service state and execution receipts after an approved action.
