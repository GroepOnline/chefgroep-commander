---
title: Keep repeated full dependency installs out of backend provenance cases
date: 2026-12-16
category: ci
module: native-artifact-build
problem_type: ci-failure
component: testing
severity: medium
tags: [ci-failure, node-tests, provenance, test-fixture]
---

# Isolate backend provenance from dependency volume

In [job 153154457519](https://github.com/GroepOnline/chefgroep-commander/actions/runs/49712525499/job/153154457519)
the pinned Zig, host and incomplete Zig cases passed in 534, 257 and 89
seconds respectively. The job hit its 30-minute cap. Those durations
include all work in each case and are not savings or a CPU attribution.

These three cases already supply a stub binary. Exercise the real builder
and installer on a temporary Git commit with the same source, package name
and version, but dependency-free npm manifests. Keep its index and objects
isolated. Check the two-path diff against the input SHA and verify the
fixture SHA at install time. A fixture is never an exact-head release.

The determinism case still builds the real input twice with separate,
uncached npm installs and checks SHA, dependency presence and equal
artifact digests. The CI artifact-smoke job still builds and verifies the
full native artifact at the actual head. The symbolic-ref case still
builds the full source artifact but extracts only the manifest it examines.

After both CI installs run
`node scripts/local-verify.mjs tests/deploy/native-artifact-build.test.mjs`.
Use the primary Node lane; compatibility deliberately skips expensive
builds. Verify all fourteen cases, including host and incomplete-Zig
rejection and the absence of installed modules in the provenance fixture.

Initialize the temporary repository with the source checkout's object
format. Otherwise a different user default makes its alternate objects
unreadable. On a SHA-1 checkout, repeat the three provenance cases with
`GIT_DEFAULT_HASH=sha256` to exercise this isolation boundary.
