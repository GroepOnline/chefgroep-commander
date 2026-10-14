# Read-only Commander publication probe (#187)

The workflow `.github/workflows/release-publication-probe.yml` runs nightly at 03:17 UTC and by manual dispatch **from main**. It is deliberately not the trusted publisher. Its permissions are read-only, it uses GitHub-hosted infrastructure, and it never creates releases, pushes images, changes tags, installs software on ChefGroep hosts or interacts with the vendor connector.

The probe executes the existing `scripts/check-release-readiness.sh`, proves the v0.3.0 tag is an ancestor of the exact main SHA, checks the GitHub release and three GHCR manifests, then (once published) downloads the release artifacts, validates checksums using the same `scripts/check-release-publish-gates.mjs` gate as the publisher and verifies artifact/image attestations.

The JSON Actions artifact records `ready`, `missing`, `mismatch` or `untrusted`. Missing is returned **only** for a real absent release/tag or explicit registry `manifest unknown` / `no such manifest`; unauthorized, malformed and network-uncertain responses never masquerade as absence. A non-ready state fails the workflow so the failure can be tracked. No token, stdout from registry/auth checks or private workstation data is recorded.

**Ordering:** PR #186 release fix → actual published immutable v0.3.0 artifacts → #187 complete published-proof record → CHE-199 live vendor-off/rollback proof in #188 → first-party ChatGPT web canary #55. A green publication probe does not prove vendor-off. This workflow must never be run on the trusted publisher group or used to justify fleet-wide vendor retirement.

Regression: `node --test tests/release/publication-probe.test.mjs`.
