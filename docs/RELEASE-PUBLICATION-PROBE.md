# Read-only Commander publication probe (#187)

The workflow `.github/workflows/release-publication-probe.yml` runs nightly at 03:17 UTC and by manual dispatch **from main**. It is deliberately not the trusted publisher. Its permissions are read-only, both jobs use the isolated `commander-ci-ephemeral` / `commander-ci-oci` ARC lane (not the trusted publisher), and it never creates releases, pushes images, changes tags, installs software on ChefGroep hosts or interacts with the vendor connector.

PR CI first verifies that the isolated runner provides `gh`, the Docker CLI (manifest-only, no daemon socket), `git`, `tar` and `curl`; the scheduled job repeats the privilege/tool check and fails closed if its runner image drifts. Do not merge until the exact-head OCI job proves these prerequisites.

The probe executes the existing `scripts/check-release-readiness.sh`, proves the v0.3.0 tag is an ancestor of the exact main SHA, checks the GitHub release and three GHCR manifests, then (once published) downloads the release artifacts, validates checksums using the same `scripts/check-release-publish-gates.mjs` gate as the publisher and verifies artifact/image attestations.

The JSON Actions artifact records `ready`, `missing`, `mismatch` or `untrusted`. Missing is returned **only** for a real absent release/tag or explicit registry `manifest unknown` / `no such manifest`; unauthorized, malformed and network-uncertain responses never masquerade as absence. A non-ready state fails the workflow so the failure can be tracked. No token, stdout from registry/auth checks or private workstation data is recorded.

**Ordering:** PR #186 release fix → actual published immutable v0.3.0 artifacts → #187 complete published-proof record → CHE-199 live vendor-off/rollback proof in #188 → first-party ChatGPT web canary #55. A green publication probe does not prove vendor-off. This workflow must never be run on the trusted publisher group or used to justify fleet-wide vendor retirement.

Regression: `node --test tests/release/publication-probe.test.mjs`.
