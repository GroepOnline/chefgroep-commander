# Cutting a Commander release

A canary may start only from an immutable exact-SHA artifact with a semver, checksums, and an explicit rollback target. Canary-to-stable promotion reuses that artifact. Do not rebuild between stages.

This document is the cut procedure. Install and activation live in `docs/MIGRATION.md`. `docs/CANARY.md` is CHE-199's vendor-off procedure, not the install-source SSOT for a cut.

## Version SSOT

`package.json` `version` is the product version. The Cargo workspace inherits the same value. `scripts/check-version-sync.mjs` fails CI when root npm, first-party `packages/*/package.json`, or `[workspace.package]` drift.

Bump that one number, then let the check fail until every first-party package matches.

## Cut sequence

1. Merge the release-candidate PR to `main`. Note the merge commit SHA. Squash rewrites SHAs, so never tag a PR head.
2. Create an annotated tag on that same commit: `git tag -a v0.1.0 <sha> -m 'ChefGroep Commander 0.1.0'` and push the tag. The tag name must be `v` plus the manifest version.
3. The tag push starts a new workflow run. One **Resolve commit identity** step rejects `vfoo` then peels the PR-head-or-event SHA to `SOURCE_SHA` before `setup-node`. Both jobs call that peeled commit `SOURCE_SHA`. Artifact upload/download names keep the raw event SHA so the pair matches. The job then builds that tree twice. `publish` downloads that same run's tarball. It does not cargo-rebuild.
4. A successful merge-push to `main` also builds a preview artifact. That is not the GitHub Release. Canary-to-stable promotion reuses the published tarball bytes. Do not rebuild between those stages.

Gates that fail closed:

- tag is `v<semver>`, not `vfoo`;
- tagged commit is an ancestor of `origin/main`;
- manifest `version` equals the tag;
- manifest `git_sha` equals the tagged commit;
- sidecar SHA-256 matches the tarball bytes.

## What the Release contains

- native tarball (`schema_version` 2);
- `.sha256` sidecar;
- inner `SHA256SUMS`;
- provenance body: source SHA, git tree, native target, rustc, donor pin from `upstream.lock.json`, and `Rollback target: <previous v* tag or none>`.

Source-profile tarballs (`schema_version` 1) stay a development/compatibility bundle. They also carry `version`. They are not the production cutover artifact.

Host rollback (`deploy/linux/rollback.sh --to=previous|vendor|<git-sha>`) is a different layer from the GitHub `Rollback target:` tag. The Release pointer names the previous published artifact. The host script moves `current` on a device.

## After publish

CHE-199 owns the vendor-off canary. Install the published tarball with `install-artifact.sh --require-native`. Do not retire vendor Desktop Commander until that canary and the rollback drill are green.
