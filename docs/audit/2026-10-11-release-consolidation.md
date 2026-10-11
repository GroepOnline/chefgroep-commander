# Commander release consolidation — 2026-10-11

## Source inventory

The starting remote main was `067e52d49fd245d51e317bee8a38517b44c4c98d`,
with product version `0.3.0`. GitHub's latest published release was `v0.2.4`.
The local primary checkout was clean on the historical `add-release-workflow`
branch. Consolidation uses registered task worktrees and preserves that checkout,
dirty historical worktrees, stashes and recovery refs.

PR #181 adds an inactive, manual CircleCI source-check configuration. Its
exact-head GitHub gates passed and source review found no blocker. It landed as
`78471f7b7edb9fbfb7652118aaec13d455aa22e2`. CircleCI's external connection is
not verified and is not a replacement for Commander's required GitHub checks.

PR #182 recovers the MCP version negotiation change. Its initial failures all
came from stale generated graphs. The repair regenerates source fingerprints
and updates the protocol document. Review found no execution/authentication
change: supported initialize versions are allowlisted; the separate remote
client retains its own protocol version. Every later PR head needs fresh CI.

## Preserved work and residuals

- The historical PR143 workflow/test changes already exist on main.
- The old update-awareness branch would restore tokens in curl arguments and
  remove newer service-scope protections. It is not imported.
- Older runner-image branches include retired Azure Spot tooling. Main's OCI
  execution contract remains authoritative.
- Main already pins grpc-js 1.14.5 and contains the stashed expected-hash repair.
- The dirty search patch would accept post-stat file growth that main rejects.
  Only its exact-byte-limit regression is reused: the exact cap succeeds and
  one extra byte is rejected, preserving main's fail-closed growth policy.

Read-only SSH checks found a clean main and additional historical work on
weg54. The three BC scan hosts had neither of the inspected Commander source
paths. Jan's direct SSH route timed out; the connected Gateway executed the
same exact-path check successfully and found no checkout there. These are
bounded path observations, not claims that each host has no other source tree.

Fourteen unpushed weg54 commits are preserved in a verified Git bundle and
local `recovery/weg54-arc-oci-20261011` ref at
`bcc42204eb638542f067f3784122edf02be751a5`. Bundle SHA-256:
`6318286de6982d3d61732280f9cad57884ec1b34967376818cb2b566d52370e2`.
Its useful OCI and cross-build changes are already on main; stale publishing
and retired runner code are preserved, not merged. No remote source branch or
installed runtime was changed.

## Dependency repair and security assessment

The root audit reported seven moderate findings through Sentry's database
instrumentations. Updating the existing optional Sentry SDK within major 10
to 10.76.2 removed those findings without enabling telemetry.

The separately installed Cloudflare adapter reported seven high findings that
the root audit did not cover. It now uses SDK 1.31.0 and the MCP 2.2.0 cohort,
plus Wrangler 4.149.0. Package-local overrides replace `agents`' older exact
MCP peer pins; the adapter remains isolated from core production dependencies.
Wrangler resolves patched sharp 0.35.5 and undici 7.29.1. CI now audits both
lockfiles and fails on high findings from either install.

Root and nested full audits report zero vulnerabilities in the prepared tree.
Focused checks cover search bounds, observability privacy, workflow contracts,
Cloudflare initialization, authentication and disabled arbitrary execution.
Canonical Node/minimum-runtime, native, security and artifact gates run on the
isolated OCI CI lane; local focused results do not substitute for those gates.

There are no new runtime network destinations, public listeners, credential
paths or telemetry configuration. Dependency installation/auditing contacts
the configured npm registry; release and CI access their existing providers.
No Rust/Zig build, Docker runtime or persistent service was started on Joep's
laptop. The laptop full-suite pre-commit hook is omitted in favor of the
required exact-head CI, preserving the project's validation routing.

## Publication blocker

The live organization group `commander-release-publisher` admits only Commander
and restricts the publisher to the main release workflow (plus historical tag
entries). Its single canonical runner `chef-release-sec-01` is offline.
Azure confirms that the existing dedicated release VM is deallocated. Starting
it failed with `ReadOnlyDisabledSubscription`: its owning subscription is
disabled and rejects writes.

The existing authenticated release endpoint variable is present. The publisher
subscription must be restored, or an explicitly approved publisher migration
must preserve the dedicated host/account, restricted group, artifact verification
and registry authority. No replacement runner is provisioned, no gate is
weakened and no publication/deployment success is implied. A future `v0.3.0`
cut must use the final reviewed main commit and explicit tagged dispatch.
