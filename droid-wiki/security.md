# Security

Commander exposes execution and file mutation. Its safety depends on authenticated authority, bounded operations, protected state and the actual deployment isolation. Command-string matching is not a sandbox.

## Implemented boundaries

| Boundary | Evidence |
| --- | --- |
| Loopback gateway | `packages/gateway/src/server.mjs` rejects non-loopback bind hosts. |
| Caller authentication | `packages/gateway/src/auth.mjs` and `packages/gateway/src/oauth.mjs` implement bearer and optional introspection. |
| Authenticated remote screenshot hop | `packages/gateway/src/forward-auth-adapter.mjs` prevents a configured remote credential from replacing missing incoming authentication. |
| Explicit device eligibility | `packages/policy/src/device-registry.js` separates lifecycle, host, adapter and credential health. |
| Filesystem preconditions | `packages/files/src/workspace-transaction.js` and `packages/files/src/workspace-guard.js` check relative paths, leases and fingerprints. |
| Secret isolation | `packages/jobs/src/env.js` allowlists child environment; `packages/policy/src/secrets.js` handles explicit grants. |
| Evidence minimization | `packages/audit/src/redact.js` and `packages/evidence/src/index.js` reject sensitive payload shapes. |
| Desktop consent | `packages/screen/src/xdg-portal.mjs` preserves portal authority and no-fallback denial. |

## Limits and proposed work

The JavaScript Linux sandbox helper explicitly returns applied:false; feature detection is not enforcement. Agent task adapters request auto-approval/bypass modes, so deployments must not rely on the agent UI for containment. Network capability labels alone are not proof of kernel-enforced egress isolation.

Device keypair pairing, rotation and signed per-action leases remain proposed in `docs/adr/ADR-0017-device-enrollment-and-signed-execution-leases.md`. Do not describe them as shipped mTLS. Audit hash chains/checkpoints are local tamper-evidence mechanisms, not protection against every privileged adversary or rollback of the whole store.

## Intentional network exceptions

Core startup must not require vendor hosted remote, Supabase or donor telemetry. Optional Daytona provisioning uses approved HTTPS API destinations; optional OpenAI ingress sends MCP traffic through its configured tunnel service; optional OAuth introspection contacts its configured authority.

`docs/adr/ADR-0018-opt-in-gateway-observability.md` permits explicitly configured Sentry/PostHog diagnostics. `packages/gateway/src/observability.mjs` sends only synthetic error categories or a fixed initialization event, disables automatic instrumentation and never accepts arbitrary request data. This is a narrow exception to the default, not blanket permission for telemetry.

## Review checklist

Test missing/expired authority, cross-device identity, outside-root access, stale hashes, secret leakage, process cleanup and tampered records. Document any new destination and keep service credentials out source files, MCP configuration, logs and semantic memory. Retain donor MIT notices.

See [policy](packages/policy.md), [bounded authority](features/security.md), [testing](development/testing.md) and [monitoring](how-to-monitor.md).
