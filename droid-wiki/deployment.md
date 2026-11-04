# Deployment

Deploy an immutable artifact, verify its source identity and digest, then activate it separately. Publishing a release, switching a symlink and running that release are different events.

## Artifact lanes

`.github/workflows/release-artifact.yml` builds the exact peeled source commit twice and compares checksum sidecars. PR builds use isolated artifact capacity; non-PR builds use the pinned native build image. It stages installer verification before uploading the artifact.

Tag publication checks semver, ancestry on main, version/source identity and tarball digest through `scripts/check-release-publish-gates.mjs`. It uploads the already-built bytes rather than rebuilding during publish. `docs/RELEASE.md` describes native schema-v2 artifacts, inner checksums and rollback provenance. Schema-v1 source bundles are compatibility/development artifacts.

## Branch-specific release workflow

This wiki's branch adds `.github/workflows/release.yml`, a separate workflow triggered by manifest changes on main or manual dispatch. It reads the manifest version, checks an existing tag's target or creates a tag, then creates a GitHub release if absent. Its version_bump input is declared but not consumed by the shown script. This path does not itself build or attach the immutable native artifact.

Treat the two workflows as distinct source paths, not proof of one validated release pipeline. Their tag/release interaction and permissions require exact-head CI review before relying on this branch operationally. No release was created during wiki generation.

## Stage, activate, verify

`deploy/linux/install-artifact.sh` accepts artifact, SHA-256 and expected source SHA. Production acceptance requires `--require-native`. Planning is separate from `--apply`, and staging is separate from `--activate`. `docs/MIGRATION.md` defines current/previous release indirection and artifact digest records outside the immutable tree.

The running gateway reports release identity captured at startup. Switching current without restarting does not prove the new code is loaded. `deploy/linux/inventory-probe.mjs` and `scripts/fleet-inventory.mjs` compare installed identity, loaded identity, digest and vendor state without activating anything.

## Rollback and host migration

`deploy/linux/rollback.sh` supports a previous first-party release and documented vendor fallback. Only perform rollback/restart with authorized runtime evidence. State export/import must be quiesced; replacement-device import strips device/session identity to prevent duplication. Live PTYs are not portable processes.

Never overwrite existing vendor services during feature/bootstrap work. Canaries and staged retirement follow `docs/CANARY.md`, `docs/MIGRATION.md` and `docs/VENDOR-REPLACEMENT-AND-ROLLOUT.md`. Historical evidence is not current fleet state.

See [configuration](reference/configuration.md), [debugging](development/debugging.md) and [migration background](background/migration.md).
