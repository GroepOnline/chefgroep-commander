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

Child environments are built from an explicit allowlist. Secrets enter a job only with a capability (scoped env, fd/stdin, temp file, TTL broker). Redaction is defense in depth.

`allowedDirectories` has no implicit home fallback. Empty list is fail-closed, not world-open.

## Consequences

- Donor `blockedCommands` behavior is documented as current (possibly dangerous) and covered by Commander-invariant tests, not golden-as-spec.
- Linux hardening (service user, cgroups, namespaces, seccomp, Landlock) is CHE-166, not M0.
