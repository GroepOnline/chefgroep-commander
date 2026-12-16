---
title: Release identity fixtures copy the installed Worker tree three times
date: 2026-12-16
category: ci
module: gateway-release-identity
problem_type: ci-failure
component: testing
severity: medium
tags: [ci-failure, node-tests, node-compat, test-fixture]
---

# Keep Worker installs out of gateway fixtures

Both Node jobs install dependencies below `packages/mcp-cloudflare` before
the suite. The release identity tests then copied all of `packages/` into
two simulated releases and one invalid release. None uses the Worker's
installed modules.

In [run 49686135258](https://github.com/GroepOnline/chefgroep-commander/actions/runs/49686135258)
the two identity tests passed in 212 and 68 seconds in the compatibility
job. That job later hit its timeout, as did other Node runs at different
points. This is avoidable work, not evidence that these tests alone
explain the timeouts.

Filter `node_modules` at the directory boundary before descent. The fixture
still copies source and uses real module imports, binary digests, symlink
switches and fresh gateway instances. Its focused preflight rejects an
installed Worker tree in any simulated release.

To reproduce, use the two locked installs from the Node CI jobs, then run
`node scripts/local-verify.mjs tests/gateway/release-identity.test.mjs`.
Check both supported CI Node versions. The assertion checks contents, not
elapsed time; runner load is variable.
