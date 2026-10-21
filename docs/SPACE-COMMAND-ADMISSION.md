# SPACE command execution: opt-in admission

SPACE remains an optional provider. The lifecycle-only provider from PR #206 is still the safe default. Command admission requires all settings below:

```text
COMMANDER_SPACE_TARGETS=1
COMMANDER_SPACE_COMMANDS=1
SPACE_API_URL=https://<approved-management-origin>
COMMANDER_SPACE_APPROVED_API_HOSTS=<approved-management-hostname>
SPACE_DATA_PLANE_URL=https://<approved-stream-origin>
COMMANDER_SPACE_APPROVED_DATA_HOSTS=<approved-stream-hostname>
SPACE_TEMPLATE=<immutable-template-version-or-digest>
SPACE_API_TOKEN=<service-owned-token>
COMMANDER_BEARER_TOKEN_FILE=<service-token-file>
# Or configure supported Commander OAuth.
```

The gateway advertises `target.execute` only when commands are explicitly enabled. Authentication is mandatory. SPACE target preparation pins its ownership to the authenticated caller; owner strings from the prompt cannot override it. The command tool accepts a whole `target.prepare` receipt, an explicit bounded argv array, and a deterministic request ID. It refuses target owners other than the caller and providers other than SPACE; it never routes an action to a durable fleet device. OAuth requires both `commander:read` and `commander:execute`.

The SPACE provider then verifies the sandbox owner, running state and expiry using the management API. The command starts only on authenticated SSE attach using a separate session bearer restricted to its configured data-plane origin, with redirects disabled. Verified completion requires an `attached` event and exit code 0. Streams cannot be resumed or automatically replayed on ambiguous transport results. No raw command credentials are accepted.

Every `request_id` binds to exactly one command payload for the life of the gateway process. A payload change under a stable `request_id` (`command`, `cwd` or `timeout_ms`) is refused with a typed policy error instead of becoming a second command; identical replays still use the deterministic remote Idempotency-Key and are deduplicated by the SPACE API, not by Commander. The local ledger retains active request_id bindings for the life of the gateway process and evicts only entries whose sandbox has expired; memory therefore grows with distinct unexpired request_ids. After a gateway restart a caller must treat the SPACE server's own idempotency contract as the authority.

Local integration tests exercise the transport and security boundary using mock endpoints, not real KVM. A successful preparation still returns `execution_ready:false` and `ttl_enforced:false` until a real SPACE deployment and reconciler satisfy admission. Cua Driver/Cua Spaces desktop permissions and Teleport/session grants remain separate opt-in controls.
