# Security and policy

## Security stance

Commander exposes machine effects. Security comes from authenticated identity, capabilities, explicit targets, isolation, network/secret policy, bounded execution and attributable evidence—not from parsing shell strings.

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

Capabilities should be narrow, composable, request-scoped where practical and auditable by stable identifier.

## Identity envelope

The transport-independent execution identity includes:

- stable principal id and kind;
- issuer, authentication plane, subject/method and audience;
- explicit tenant/namespace scope;
- allow/deny decision, policy identifiers and effective capabilities;
- credential references and expiry, never credential material;
- request, trace, idempotency, parent and audit correlation ids.

Unknown fields and secret-bearing values fail closed. A denied envelope is evidence, not authority.

## Secret handling

Preferred patterns:

- short-lived environment entry for one job;
- stdin/file-descriptor injection;
- restrictive temporary credential file with immediate cleanup;
- brokered repository-scoped token with a short TTL.

Redaction is defense in depth. It does not authorize collecting full environments or command transcripts.

## Network and ingress

- Tailscale/private networking is gateway-to-device transport, not public client ingress.
- OpenAI Secure MCP Tunnel is optional egress and adapter health is separate from Commander health.
- Cloudflare/direct HTTP/stdio remain alternative adapters to the same contract.
- Daytona API destinations are HTTPS and allowlisted before SDK loading.
- Enabling an adapter must not copy its credentials into `commanderd` child environments.

## Audit integrity

Events form a hash chain over canonical redacted records. Application and database protections reject updates/deletes. Checkpoints make later mutation/deletion detectable. Large/raw outputs live behind content-addressed references.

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
- provider host allowlist and raw credential rejection.
