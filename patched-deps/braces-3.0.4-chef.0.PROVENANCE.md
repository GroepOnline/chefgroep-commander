# Retired private braces patch

Retired on 2026-11-08 after GitHub withdrew
[GHSA-vfj7-8cjw-p6xm / CVE-2026-93687](https://github.com/advisories/GHSA-vfj7-8cjw-p6xm)
on 2026-10-23 at 12:53:02 UTC because it was not practically exploitable.

The [official npm registry](https://registry.npmjs.org/braces/latest) still publishes
`braces@3.0.3`; [upstream PR #72](https://github.com/micromatch/braces/pull/72) was closed
without a release containing its depth guards. The root dependency and override now
pin the official `3.0.3` tarball and registry integrity from `package-lock.json`.
This replaces the obsolete private version in npm's audit payload. The dependency
audit still fails for high and critical advisories; no advisory is suppressed.

Historical patch provenance: `braces@3.0.3` (MIT) plus upstream PR #72 at
`28d440b5dd449dbf1fe6f3506cf94ecca4d02660`, with depth guards in
parse/compile/expand/stringify. The removed `braces-3.0.4-chef.0.tgz` had SHA-256
`3100dbec4164c04cc54d303259029e9aa07e4423e82c3f79dfc8b6b7d02a81bb`.
