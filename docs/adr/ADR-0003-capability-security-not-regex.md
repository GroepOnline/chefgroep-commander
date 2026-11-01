# ADR-0003: Capability-based security; regex blocking is not a sandbox

Status: Accepted
Date: 2026-08-23
Issue: CHE-161 / CHE-166

## Context

Desktop Commander uses `blockedCommands` and `allowedDirectories` (with home fallback and empty-array = full filesystem). Command-string filters are bypassable (`bash -c`, env, interpreters). Wholesale `process.env` inheritance can leak service credentials into child shells.

## Decision

Authorization is **identity + capabilities + isolation**:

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
```

`blockedCommands` may remain as a UX guard only. It is never the security boundary.

`process.exec:sandboxed` authorizes execution only inside an enforcing backend:
the fs.* grants and network.egress qualifier bind what the backend must
install around the child, not merely what the gateway checks before spawn.
No execution backend can declare enforcement yet: `execConfinement` is an
inert field and the supervisor gates every path on `'none'`, so sandboxed
execution always denies until CHE-166 lands OS isolation. `process.exec:trusted` is ambient by explicit deployment contract
(`COMMANDER_EXEC_POLICY_CLASS=trusted`), never by caller-supplied policy or
capability fields.

Child environments are built from an explicit allowlist. Secrets enter a job only with a capability (scoped env, fd/stdin, temp file, TTL broker). Redaction is defense in depth.

`allowedDirectories` has no implicit home fallback. Empty list is fail-closed, not world-open.

## Consequences

- Donor `blockedCommands` behavior is documented as current (possibly dangerous) and covered by Commander-invariant tests, not golden-as-spec.
- Linux hardening (service user, cgroups, namespaces, seccomp, Landlock) is CHE-166, not M0.
