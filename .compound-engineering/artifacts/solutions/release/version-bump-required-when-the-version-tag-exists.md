---
title: readiness fails on main because product source changed after the version tag — bump the version instead of widening the allowlist
date: 2026-11-07
category: release
module: release-readiness
problem_type: ci-failure
component: workflows
severity: medium
applies_when:
  - the readiness job fails with '<tag> belongs to <sha>; changed product source requires a version bump before cutting'
  - main carries product changes since the commit the current package.json version is tagged at
tags:
  - release
  - readiness
  - version-sync
  - tag-ownership
  - ci-failure
---

# `readiness` fails after product source lands on an already-tagged version

Observed on `GroepOnline/chefgroep-commander` main at `3af1d47` (the #320
squash). The `readiness` job runs `scripts/check-release-readiness.sh` on every
push to main that touches version manifests, and it failed with:

```
v0.3.6 belongs to 4941ec5b94dbdedf69976af9fa12925b511d5faf; changed product source requires a version bump before cutting
```

- This is not a flaky check and not a runner problem: tag `v0.3.6` is the
  published immutable source tag, and 193 files (including `packages/**` and
  `crates/**`) changed on main since it. The rule says a version whose tag is
  already cut cannot keep shipping product source.
- Fix: bump the workspace version to the next unused value (`0.3.7`) in every
  synchronized manifest — root `package.json` + `package-lock.json`,
  `Cargo.toml` `[workspace.package]`, `Cargo.lock` members, every
  `packages/*/package.json`, the isolated `packages/mcp-cloudflare` manifest and
  lock, and `SERVER_VERSION` in `packages/mcp-cloudflare/src/contract.mjs`.
  `node scripts/check-version-sync.mjs` proves the set is consistent.
  With `v0.3.7` untagged the preflight reports that the version is available
  for a separately authorized release cut and exits 0. Publication still stays
  exclusive to `release-artifact.yml` on an explicitly cut tag.
- Do not "fix" this by extending the metadata allowlist in the shell script:
  that allowlist covers publication, docs, tests, wiki and the release scripts
  only. Product source intentionally requires a version bump.

## Working routes

1. After merging product source, bump the version in the same PR that changes
   the tags' ownership story, or expect the next main push to fail `readiness`.
2. `node scripts/ci/release-tag-ownership.mjs` mirrors the rule locally and runs
   in the pre-push preflight (`scripts/prepush.mjs`). It exits 0 when the tag is
   absent, 0 when only allowlisted metadata changed since the tag, and 1 when
   product source changed — the same message CI prints.
   `tests/ci/release-tag-ownership.test.mjs` also parses the `case` block in
   `scripts/check-release-readiness.sh` so the local allowlist cannot drift from
   the CI one.
3. `readiness` is a main-only workflow (`if: github.ref == 'refs/heads/main'`).
   A green PR gate does not prove it; check the main run after merge.
