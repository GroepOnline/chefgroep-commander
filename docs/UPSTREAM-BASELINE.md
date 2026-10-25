# Upstream baseline and donor policy

## Donor repositories

Primary donor/reference:

- `wonderwhy-er/DesktopCommanderMCP`
- behavioral baseline: release/version `0.2.47` unless the audit proves the installed fleet build differs.

Privacy research reference:

- `delano/DesktopCommanderMCP-with-privacy`

The privacy fork is not authoritative and must not be merged blindly. Use it to identify privacy-related diffs and missed callbacks.

## Import strategy

Do not start by copy-pasting selected files into a new architecture. First establish a reproducible donor snapshot and golden behavior tests, then remove/replace components in controlled commits.

Recommended workspace layout during the bootstrap lane:

```text
/vendor/upstream-desktop-commander/   # pinned source snapshot, not production package
/docs/audit/                          # inventory/removal/security reports
/packages/mcp-compat/                 # temporary compatibility facade
/crates/commanderd/                   # new Rust daemon, introduced incrementally
/crates/protocol/                     # versioned internal wire/domain types
```

If keeping the complete donor tree inside the repo creates too much noise, use a script/subtree import in the working branch and preserve a machine-readable upstream commit SHA. The final repository does not need to retain dead donor code forever.

The executable `packages/mcp-compat/bin/commander-stdio.mjs` is the first-party
loopback gateway facade, not the retained donor TypeScript server. It needs no
donor npm dependencies. The SDK, Zod, schema converter and file helpers used by
that reference server are not installed by the root release dependency graph and
must not remain advertised as runtime dependencies of the facade. The stdio
transport tests cover its executable behavior; the pinned vendor snapshot and
MIT notices remain unchanged.

## Removal candidates

Audit before deleting. Expected categories:

- external telemetry/capture/usage tracking;
- A/B testing and feature flags backed by vendor services;
- onboarding/feedback/browser promotion;
- hosted remote/Supabase-specific connection logic;
- PDF/Excel/image/UI tooling irrelevant to a headless execution daemon;
- external ripgrep binary/install path;
- self-update paths that can reintroduce removed behavior.

Every deletion must identify tests/workflows that replace or intentionally drop its behavior.

## Preserve temporarily

Preserve until compatibility tests exist:

- tool schemas that current clients actually depend on;
- cross-platform shell and path edge cases;
- PTY/process interaction semantics;
- file editing correctness cases;
- current config migration behavior.

Preservation is temporary compatibility, not architectural endorsement.

## License

Desktop Commander MCP is MIT licensed. Any copied or substantially derived code must retain the upstream copyright and MIT permission notice. The exact upstream license snapshot is stored in `LICENSES/DesktopCommanderMCP-MIT.txt`.

Do not imply that ChefGroep owns upstream code. New Commander-original code can use the repository's chosen first-party license later; license boundaries must remain explicit.

## Upstream relationship

Configure upstream as read-only/reference only. Do not enable automated merges, Dependabot-style source sync, or update jobs that can silently restore telemetry/remote behavior.

A future upstream-diff bot may produce advisory reports only:

```text
new upstream commit
 -> classify security/bug/feature changes
 -> produce patch suggestions
 -> human/agent review
 -> explicit cherry-pick/reimplementation
```

## Production rule

No bootstrap commit may modify the currently installed Desktop Commander service on fleet machines. Replacement begins only after a canary build, compatibility report, zero-egress evidence and rollback procedure exist.