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

There are no new product runtime network destinations, public listeners, credential
paths or telemetry configuration. Dependency installation/auditing contacts
the configured npm registry; release and CI access their existing providers.
No Rust/Zig build, Docker runtime or persistent service was started on Joep's
laptop. The laptop full-suite pre-commit hook is omitted in favor of the
required exact-head CI, preserving the project's validation routing.

## Publisher migration

The initial organization group `commander-release-publisher` admitted only Commander
and restricts the publisher to the main release workflow (plus historical tag
entries). Its single canonical runner `chef-release-sec-01` is offline.
Azure confirms that the existing dedicated release VM is deallocated. Starting
it failed with `ReadOnlyDisabledSubscription`: its owning subscription is
disabled and rejects writes.

Joep explicitly authorized using an existing BC edge/ARM server. Read-only
host inventory selected ARM64 `bc-edge-1`: no existing GitHub runners, low
load, 8 GiB RAM and 24 GiB free disk. `bc-scan-arm` already hosts five runners;
the x64 scan host has only 1 GiB RAM. The migration uses a dedicated private
account and rootless Docker under a 60% CPU / 3 GiB / 1536-task account budget.
The shared kernel and host-administrator trust are explicit in
[ADR-0022](../adr/ADR-0022-bc-edge-rootless-publisher.md).

The group is restricted to Commander and the release/admission workflows on
main. Builds remain on OCI. Both container architectures must pass their
binary and MCP probes before any registry push; ARM64 is native on edge,
AMD64 is QEMU-emulated and recorded as such. Existing edge services and the
deallocated Azure VM are preserved. Host installation, admission, publication
and deployment each require their own live evidence. A `v0.3.0` cut must use
the final reviewed main commit and explicit tagged dispatch.

Live BC preparation verified publisher UID 1003, its sole private group and
0700 home/runtime, the rootless owner socket, masked system Docker units,
the bounded slice, and the runner's systemd restrictions. A transient check
with the same service restrictions verified Docker access and private cache
writes. ProtectHome requires explicit binds for both the private home and
the account's `/run/user/1003`; no other user's runtime is exposed.

The runner registered as `bc-edge-1-commander-publisher` (organization ID 9924)
and came online with ARM64 and the specific rootless label. Group 16 now admits
only the two main release/admission refs, only Commander, and no public repos.
Cloudflared and vendor Desktop Commander retained original PIDs 893 and 897
and their active-enter timestamps through installation.

The pinned Node 22.22.1 image ran natively as ARM64. Noble QEMU 8.2 crashed
on AMD64 Node (`MAPERR 0x20`); disabling JIT or seccomp did not resolve it.
The fixed Debian Backports QEMU 10.0.2 package and extracted static emulator
match their signed-index-derived checksums; only that binary was extracted,
with an exact binfmt-file override. AMD64 Node then passed with default JIT
and seccomp. The pins and rationale are recorded in ADR-0022 and the bootstrap.
These are publisher/base-image admission results, not the new Commander
artifact's container or product deployment proof. The main workflow smoke
and final tagged publication still need their own run receipts.

Reconciliation security review found root writes through publisher-owned home
descendants could follow a symlink on later preparation. All such writes,
extraction and permission changes now execute as the publisher UID. The
root-managed endpoint file moved to `/etc/chefgroep-commander-publisher/runner.env`.
A live adversarial fixture pointed the publisher's `bin` directory at a
root-owned canary: preparation failed on the UID's permission boundary, while
canary content, ownership and modes remained unchanged. The fixture was removed,
the private directory restored, and normal preparation passed. Root never
recursively changes ownership in the publisher-home tree.
