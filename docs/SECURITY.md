# Security model

## Security stance

Commander exposes code execution. A shell is not made safe by checking command strings. The security boundary must be identity + capabilities + filesystem/process isolation + explicit network/secret policy.

## Core invariants

1. No unexpected external egress from the daemon or gateway.
2. Telemetry is first-party, explicit and off by default during bootstrap.
3. Device daemons have no required public inbound port.
4. `allowedDirectories` has no implicit home-directory fallback.
5. Durable sessions/jobs are explicitly device-scoped.
6. Secrets are not inherited wholesale from the parent service environment.
7. Audit search indexes redacted metadata/summaries, not raw secrets.
8. Destructive file writes require transactional pre-image capture.
9. Untrusted execution must not rely on `blockedCommands` for containment.
10. Upstream updates never auto-merge into production Commander code.

## Capability examples

```text
fs.read:/srv/foo/**
fs.write:/srv/foo/**
process.exec:sandboxed
process.exec:trusted
process.signal:own
network.egress:none
network.egress:restricted
secrets.use:github-prod
system.service:restart:chef-*
screen.capture
```

A regex/command denylist may remain as a UX guard, but it is not authorization.

## Principal model

Every request must resolve to a principal. Principals may represent a human, ChatGPT client, Cursor worker, Kater chain, CI identity or service account.

Audit events record principal, device, session, action, result, timestamps and mutation references.

## Secrets

Default child environments should be constructed from an allowlist, not copied from the daemon's complete environment. Secret material should enter jobs only when a capability explicitly permits it.

Preferred secret injection methods:

- short-lived environment entry scoped to one job;
- file descriptor/stdin injection;
- temporary credential file with restrictive permissions and immediate cleanup;
- brokered token retrieval with TTL.

Redact known secret values and common token formats before audit/output persistence. Redaction is defense in depth, not permission to log everything.

## Isolation roadmap

Linux first:

- dedicated service user;
- process groups + cgroups for cleanup/resource budgets;
- namespaces where appropriate;
- seccomp profile by execution class;
- Landlock/path restrictions where practical;
- explicit network namespace/egress policy for sandboxed jobs.

Trusted host-admin execution remains possible, but only through an explicit capability and separate policy class.

Screen capture is also trusted-only. `screen.capture` must be granted explicitly and does not authorize bypassing Wayland/XDG Desktop Portal consent or desktop-session security. Wayland portal denial/cancellation/timeout never falls through to X11; X11 is eligible only for an explicitly reported X11 session. Enabling the capability requires gateway bearer authentication. The capture helper receives only an allowlisted desktop environment, outputs live under an owner-only directory as `0600` files, and managed screenshots expire on a bounded retention timer with startup reconciliation. Capture artifacts remain device-local unless another explicitly authorized evidence/export path moves them.

## Audit integrity

SQLite is the local index/store, but append-only behavior must be enforced in the application and DB schema/triggers. Events are hash chained:

```text
previous_hash
canonical_event
-> event_hash
```

Periodically sign/checkpoint the chain so deletion or mutation becomes detectable. FTS5 should index safe summaries and metadata. Large/raw output belongs in referenced blobs.

## Transport

External clients (including ChatGPT) authenticate at Cloudflare Access/OAuth where appropriate and speak Streamable HTTP MCP to the gateway (ADR-0006). Loopback gateway binds are unauthenticated test-only. Gateway-to-device routing uses the private network (Tailscale). Device identity should evolve toward per-device keypairs/mTLS-equivalent authenticated channels rather than shared bearer secrets. Do not reintroduce Desktop Commander hosted remote or Supabase.

## Required security tests

- zero unexpected egress test under normal tool use;
- attempts to access outside allowed paths fail closed;
- session cannot migrate to another device by PID collision;
- environment inheritance test proves unrelated service secrets are absent;
- canceled/timed-out jobs leave no child process/zombie;
- transactional write crash test preserves original file;
- audit mutation/deletion is detected by chain verification;
- snapshot restore reproduces the expected pre-image;
- Cloudflare/Tailscale routing does not expose a daemon publicly.

## Deployment constraint

Do not replace the current Desktop Commander service until baseline compatibility and rollback are proven on a non-critical canary host.