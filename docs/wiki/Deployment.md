# Deployment

Deploy an immutable artifact, verify its source identity and digest, then activate it separately. Publishing a release, switching a symlink and running that release are different events.

## Artifact lanes

``.github/workflows/release-artifact.yml` builds the exact peeled source commit twice per target (`x86_64` and `aarch64`, ADR-0019) and compares checksum sidecars. Builds run on the isolated OCI ARC pool; publication is serialized by release tag and uploads the already-built bytes rather than rebuilding during publish. The trusted `commander-release-publisher` runner group re-verifies manifest, source ancestry and digests before attaching artifacts, and additionally ships a checksummed plugin zip, an attested multi-platform GHCR image and a docs companion tarball. `docs/RELEASE.md` describes native schema-v2 artifacts, inner checksums and rollback provenance.

## Release readiness workflow

`.github/workflows/release.yml` is a non-publishing readiness preflight on `main`: it verifies version synchronization and tag ownership via `scripts/check-release-readiness.sh`. It neither builds nor attaches release bytes; publication remains exclusive to `release-artifact.yml` on an explicitly cut tag. A scheduled `release-publication-probe.yml` separately records whether the trusted lane could publish, without holding credentials on ephemeral CI.

## Stage, activate, verify

`deploy/linux/install-artifact.sh` accepts artifact, SHA-256 and expected source SHA. Production acceptance requires `--require-native`. Planning is separate from `--apply`, and staging is separate from `--activate`. `docs/MIGRATION.md` defines current/previous release indirection and artifact digest records outside the immutable tree.

The running gateway reports release identity captured at startup. Switching current without restarting does not prove the new code is loaded. `deploy/linux/inventory-probe.mjs` and `scripts/fleet-inventory.mjs` compare installed identity, loaded identity, digest and vendor state without activating anything.

## Rollback and host migration

`deploy/linux/rollback.sh` supports a previous first-party release and documented vendor fallback. Only perform rollback/restart with authorized runtime evidence. State export/import must be quiesced; replacement-device import strips device/session identity to prevent duplication. Live PTYs are not portable processes.

Never overwrite existing vendor services during feature/bootstrap work. Canaries and staged retirement follow `docs/CANARY.md`, `docs/MIGRATION.md` and `docs/VENDOR-REPLACEMENT-AND-ROLLOUT.md`. Historical evidence is not current fleet state.

See [configuration](Reference-Configuration.md), [debugging](Development-Debugging.md) and [migration background](Migration.md).
