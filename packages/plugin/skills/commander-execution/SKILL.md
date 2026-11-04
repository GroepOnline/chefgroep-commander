---
name: commander-execution
description: Run one authorized bounded command on an explicit Commander device using typed executable and literal argv.
---

# Bounded execution

Confirm the user's device and execution scope. Discover machine.run's current schema.
Prefer executable plus literal argv and execution_mode exec; do not concatenate
untrusted text into command strings. Shell expansion requires an explicit shell
request and process.shell capability, never a fallback after exec is denied.

Set a finite timeout_ms. Supply a stable request_id and, when supported, an
idempotency_key for a retry of the same semantic operation. Never reuse the key
with changed arguments or invent success after a timeout. Query the returned job
identity before retrying an UNKNOWN outcome. PID is not a routing identity.

Child env_overlay must be an explicit minimal allowlist; do not pass the full
environment, service tokens or private keys. COMMANDER_ALLOWED_DIRS is filesystem
API policy, not an OS sandbox for commands. Auth and client approval are separate:
obtain required approval for destructive or external effects and preserve server policy.

Summarize structured status and bounded evidence. Do not publish raw terminal dumps,
secrets or private files. Verify the intended effect before saying the operation succeeded.
