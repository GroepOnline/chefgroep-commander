# Security and policy

Consolidated from `wiki/Security-and-Policy.md`, `droid-wiki/security.md` and
`droid-wiki/features/security.md`. Updated to `main@1f75f588` (v0.3.9).

## Security stance

Commander exposes machine effects. Security comes from authenticated identity,
capabilities, explicit targets, isolation, network/secret policy, bounded
execution and attributable evidence—not from parsing shell strings. Command
denylists remain UX guardrails; a policy label is not kernel containment.

## Trust boundaries

```mermaid
flowchart LR
  U[Untrusted intent/prompt] --> A[Authenticated adapter]
  A --> G[Gateway authorization]
  G --> R[Route and target eligibility]
  R --> D[Device-local authorization]
  D --> OS[OS/process/filesystem boundary]
  OS --> E[Redacted evidence]

  classDef untrusted fill:#fce9e7,stroke:#e56458,color:#2c2c2b;
  classDef boundary fill:#e5f2fc,stroke:#2783de,color:#2c2c2b;
  classDef evidence fill:#e8f1ec,stroke:#46a171,color:#2c2c2b;
  class U untrusted;
  class A,G,R,D,OS boundary;
  class E evidence;
```

## Implemented boundaries

| Boundary | Evidence |
| --- | --- |
| Loopback gateway by default | `packages/gateway/src/server.mjs` rejects non-loopback `COMMANDER_HOST` binds; an optional `COMMANDER_FLEET_HOST` remote bind is refused unless authentication is configured. |
| Caller authentication | `packages/gateway/src/auth.mjs` and `packages/gateway/src/oauth.mjs` implement bearer and optional introspection; identity-bound MCP sessions prevent another caller adopting a transport session. |
| Authenticated remote screenshot hop | `packages/gateway/src/forward-auth-adapter.mjs` prevents a configured remote credential from replacing missing incoming authentication. |
| Explicit device eligibility | `packages/policy/src/device-registry.js` separates lifecycle, host, adapter and credential health. |
| Graph handoff integrity | `packages/graph` rejects rewritten `device_id`s, resident handlers and command text in control steps. |
| Filesystem preconditions | `packages/files/src/workspace-transaction.js` and `packages/files/src/workspace-guard.js` check relative paths, leases and fingerprints. |
| Secret isolation | `packages/jobs/src/env.js` allowlists child environment; `packages/policy/src/secrets.js` handles explicit grants. |
| Evidence minimization | `packages/audit/src/redact.js` and `packages/evidence/src/index.js` reject sensitive payload shapes. |
| Desktop consent | `packages/screen/src/xdg-portal.mjs` preserves portal authority and no-fallback denial. |
| Bounded diagnostics | `packages/gateway/src/observability.mjs` sends only fixed synthetic categories; opt-in only. |

## Core invariants

1. No unexpected daemon/gateway egress.
2. Telemetry is explicit and off by default during bootstrap.
3. Device daemons have no required public inbound port.
4. Empty allowed-directory configuration denies access; there is no implicit home fallback.
5. Durable routes are device-scoped.
6. Child environments use an allowlist rather than inheriting all service secrets.
7. Audit search stores redacted summaries and metadata, not raw output or secret values.
8. Destructive writes require a transactional pre-image.
9. Native failure does not silently downgrade to a weaker fallback.
10. Provider credentials remain service-side.

## Enforcement path

Authentication runs at the gateway. Optional OAuth introspection validates
audience, plane, expiry and scopes. Screenshot forwarding checks authentication
at the incoming hop before using remote credentials.

`Policy.lease()` in `packages/policy/src/policy.js` provides fresh request
budgets without silently adding capabilities. Workload policy can only tighten
background authority. Device registry checks reject ineligible explicit routes,
while the destination gateway remains another authorization boundary.

Workspace writes add finite ownership, Git fingerprints and content checks.
Child processes receive allowlisted environments plus explicitly permitted
overlays. Audit/evidence schemas reject raw secret fields.

## Capability model

Examples:

```text
fs.read:/srv/repo/**
fs.write:/srv/repo/**
process.exec:sandboxed
process.exec:trusted
process.signal:own
network.egress:none
network.egress:restricted
secrets.use:github-read-grant
system.service:restart:chef-*
screen.capture
```

Capabilities should be narrow, composable, request-scoped where practical and
auditable by stable identifier.

## Identity envelope

The transport-independent execution identity includes:

- stable principal id and kind;
- issuer, authentication plane, subject/method and audience;
- explicit tenant/namespace scope;
- allow/deny decision, policy identifiers and effective capabilities;
- credential references and expiry, never credential material;
- request, trace, idempotency, parent and audit correlation ids.

Unknown fields and secret-bearing values fail closed. A denied envelope is
evidence, not authority.

## Secret handling

Preferred patterns:

- short-lived environment entry for one job;
- stdin/file-descriptor injection;
- restrictive temporary credential file with immediate cleanup;
- brokered repository-scoped token with a short TTL.

Redaction is defense in depth. It does not authorize collecting full
environments or command transcripts.

## Network and ingress

- Tailscale/private networking is gateway-to-device transport, not public client ingress.
- OpenAI Secure MCP Tunnel is optional egress and adapter health is separate from Commander health.
- Cloudflare/direct HTTP/stdio remain alternative adapters to the same contract.
- Daytona and SPACE API destinations are HTTPS and allowlisted before SDK loading.
- Optional OAuth introspection contacts its configured authority.
- Enabling an adapter must not copy its credentials into `commanderd` child environments.
- The Cloudflare Worker compatibility surface keeps `local_action` disabled and fail-closed; it carries no process or network executor.

## Limits and proposed work

`packages/policy/src/linux.js` detects namespace/cgroup/seccomp/Landlock signals
but explicitly does not apply a kernel sandbox — even its opt-in flag reports the
JavaScript path does not enable containment. Agent task adapters request
auto-approval/bypass modes, so deployments must not rely on the agent UI for
containment. Network capability labels alone are not proof of kernel-enforced
egress isolation.

Device keypair pairing, rotation and signed per-action leases remain proposed in
ADR-0017; do not describe them as shipped mTLS. Audit hash chains/checkpoints
are local tamper-evidence mechanisms, not protection against every privileged
adversary or rollback of the whole store.

## Audit integrity

Events form a hash chain over canonical redacted records. Application and
database protections reject updates/deletes. Checkpoints make later
mutation/deletion detectable. Large/raw outputs live behind content-addressed
references.

## Required tests

- unexpected-egress denial;
- path escape and symlink/race cases;
- PID collision and cross-device routing denial;
- child environment secret absence;
- timeout/cancel process-group cleanup;
- crash-safe file write and exact pre-image restore;
- audit mutation/deletion detection;
- disabled-ingress health independence;
- screenshot consent, retention, rate and disk-budget behavior;
- provider host allowlist and raw credential rejection;
- remote bind without configured authentication.

## Review checklist

Test missing/expired authority, cross-device identity, outside-root access,
stale hashes, secret leakage, process cleanup and tampered records. Document any
new destination and keep service credentials out of source files, MCP
configuration, logs and semantic memory. Retain donor MIT notices.

## Key source files

| File | Purpose |
| --- | --- |
| `packages/gateway/src/oauth.mjs` | Introspection and scope validation |
| `packages/gateway/src/forward-auth-adapter.mjs` | Authenticate before remote forwarding |
| `packages/policy/src/policy.js` | Capability/budget authority |
| `packages/policy/src/workload.js` | Background demotion |
| `packages/policy/src/linux.js` | Explicit sandbox implementation limit |
| `packages/targets/src/fabric.js` | Provider and caller-ownership admission |

## Read next

- [Security spec](../SECURITY.md) — canonical security document.
- [Policy package](Packages-policy.md) — implementation map.
- [Development testing](Development-Testing.md) — required negative cases.
