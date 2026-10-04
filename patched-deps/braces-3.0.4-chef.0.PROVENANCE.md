# patched-deps/braces-3.0.4-chef.0.tgz

Temporary patched build of `braces` (MIT, https://github.com/micromatch/braces).

- Base: braces@3.0.3 from the npm registry (latest published release).
- Patch: lib/* changes from upstream PR https://github.com/micromatch/braces/pull/72
  (head 28d440b5dd449dbf1fe6f3506cf94ecca4d02660) - depth guards in parse/compile/expand/stringify.
- Fixes: CVE-2026-93687 / GHSA-vfj7-8cjw-p6xm (stack exhaustion via deeply nested patterns).
  The advisory lists no patched version (`<= 3.0.3`), hence the version is bumped to 3.0.4-chef.0.
- Reaches us via @daytona/sdk@0.207.0 -> fast-glob@3.3.3 -> micromatch@4.0.8 -> braces.
- Wired in via root dependency `file:patched-deps/...` + `overrides.braces = "$braces"` in package.json.
- Lives in `patched-deps/` (not `vendor/`, which holds upstream-desktop-commander) and is staged into
  release artifacts by scripts/build-release-artifact.sh, scripts/build-runtime-from-source.sh and
  scripts/runtime-deps.sh, because `npm ci` runs in an isolated dir that only gets package.json + lockfile.
- tarball sha256: 3100dbec4164c04cc54d303259029e9aa07e4423e82c3f79dfc8b6b7d02a81bb

## Removal condition
Delete this directory, the `braces` dependency and the `braces` override, and the `patched-deps` handling in the
three scripts above, as soon as an upstream braces release > 3.0.3 containing the depth guard is published
(or @daytona/sdk drops fast-glob). Then re-run `npm install` and `npm audit --audit-level=high`.
