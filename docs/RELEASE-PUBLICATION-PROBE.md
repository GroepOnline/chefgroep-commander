# Read-only Commander publication probe (#187)

The workflow `.github/workflows/release-publication-probe.yml` runs nightly at 03:17 UTC and by manual dispatch **from main**. It is deliberately not the trusted publisher. Its permissions are read-only, both jobs use the isolated `commander-ci-ephemeral` / `commander-ci-oci` ARC lane (not the trusted publisher), and it never creates releases, pushes images, changes tags, installs software on ChefGroep hosts or interacts with the vendor connector.

PR CI first verifies that the isolated runner provides `gh`, the Docker CLI (manifest-only, no daemon socket), `git`, `tar` and `curl`; the scheduled job repeats the privilege/tool check and fails closed if its runner image drifts. Do not merge until the exact-head OCI job proves these prerequisites.

By default the probe derives its intended immutable tag as `v` plus the checked-out root `package.json` version. An unset or empty `RELEASE_TAG` uses that default; direct collector invocations may explicitly override it with a `v<major>.<minor>.<patch>` tag. Source versions and overrides must use canonical non-negative integer components (no leading zeroes, prerelease/build suffixes, whitespace or arbitrary refs). Malformed values fail closed before external probes.

The probe executes the existing `scripts/check-release-readiness.sh`, proves the selected tag is an ancestor of the exact main SHA, checks the GitHub release and three GHCR manifests, then (once published) downloads the release artifacts, validates checksums using the same `scripts/check-release-publish-gates.mjs` gate as the publisher and verifies artifact/image attestations. An explicit override does not bypass readiness, identity or provenance checks.

The JSON Actions artifact records `ready`, `missing`, `mismatch` or `untrusted`. Missing is returned **only** for a real absent release/tag or explicit registry `manifest unknown` / `no such manifest`; unauthorized, malformed and network-uncertain responses never masquerade as absence. Attestation and digest failures name the gap in the log and the receipt (`attestation issuer mismatch`, `attestation not found`, `image digest not found`, or a digest that does not match the tag manifest). Those reasons do not include verifier stderr.

A scheduled run whose GitHub release and all three GHCR manifests are `missing` exits 0 and records outcome `missing`. The log says the probe skipped and is not a pass. `workflow_dispatch` still fails on that absence. `mismatch` and `untrusted` always fail, including after any release or image exists, so a published artifact with a bad attestation or digest stays red. A green scheduled run with outcome `missing` is not the seven-day publication-health signal. No token, stdout from registry/auth checks or private workstation data is recorded.

**Ordering:** reviewed release fixes → actual published immutable artifacts for the selected tag → complete published-proof record → CHE-199 live vendor-off/rollback proof in #188 → first-party ChatGPT web canary #55. A green publication probe does not prove vendor-off. This workflow must never be run on the trusted publisher group or used to justify fleet-wide vendor retirement.

Regression: `node --test tests/release/publication-probe.test.mjs`.
