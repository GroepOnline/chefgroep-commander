---
name: commander-execution
description: Run one authorized bounded command on an explicit Commander device using typed executable and literal argv.
---

# Bounded execution

## Trigger

Use for one authorized command on an explicitly selected Commander device, with a bounded runtime and a checkable intended effect.

## Do not use

Do not use for a policy-denied file operation, an unselected device or an unbounded shell session. Use commander-jobs to inspect an existing or uncertain job.

## Inputs

Require device_id, finite timeout_ms, the intended effect and a stable request identity. For execution_mode exec, supply executable and literal argv. For an explicitly requested shell operation, supply command with execution_mode shell and the process.shell capability; omit executable. Confirm the gateway's configured execution root: machine.run uses that cwd and has no per-request cwd field. Discover required capabilities from the active tool schema.

## Procedure

1. Confirm the user's device, configured execution root and execution scope. Discover machine.run's current schema.
   Prefer executable plus literal argv and execution_mode exec; do not concatenate
   untrusted text into command strings. Shell expansion requires an explicit shell
   request and process.shell capability, never a fallback after exec is denied.

2. Set a finite timeout_ms. Supply a stable request_id and, when supported, an
   idempotency_key for a retry of the same semantic operation. Never reuse the key
   with changed arguments or invent success after a timeout. Query the returned job
   identity before retrying an UNKNOWN outcome. PID is not a routing identity.

## Pitfalls

Child env_overlay must be an explicit minimal allowlist; do not pass the full
environment, service tokens or private keys. COMMANDER_ALLOWED_DIRS is filesystem
API policy, not an OS sandbox for commands. Auth and client approval are separate:
obtain required approval for destructive or external effects and preserve server policy.

## Evidence gate

Summarize structured status and bounded evidence. Do not publish raw terminal dumps,
secrets or private files. Verify the intended effect before saying the operation succeeded.

Use [verification references](references/verification.md) for source checks and the required runtime evidence.
