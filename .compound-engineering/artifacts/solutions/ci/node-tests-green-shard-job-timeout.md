---
title: Fully green node-tests shard is cancelled by the job-level timeout during cleanup
date: 2026-12-16
category: ci
module: node-tests-sharding
problem_type: ci-failure
component: workflows
severity: medium
applies_when:
  - node-tests shard content passes but the job result is cancelled
  - the log reaches test reporting or artifact upload close to the job timeout
  - the same shard class has already hit a finite timeout once on the shared OCI runner
tags:
  - ci-failure
  - node-tests
  - timeout
  - shared-runner
---

# Node-tests timeout must include cleanup and reporting headroom

Observed on PR #613, run `49823661380`, job `node-tests (1)` on exact head
`26ee9ad43158857b54a714ab679cbf7fbb53677c`. The shard's tests passed, the timing
artifact upload completed, and post-job cleanup started, but the 30 minute job
ceiling was reached before GitHub Actions could mark the job successful. The
merge gate correctly failed closed on the cancelled matrix result.

## Root cause

The timeout budget was derived from test execution time, while the job also pays
for checkout, setup, cache restore, test reporting, artifact upload, cache
post-processing and cleanup. On the shared 2-vCPU ephemeral runner those fixed
costs can consume the remaining seconds after an otherwise green shard.

## Fix

Keep the finite hang bound, but size it for the whole job rather than only the
test body: `node-tests` uses a 40 minute ceiling. This does not skip, delete or
weaken any test assertion; a genuinely hung suite still fails closed.

Local preflight: `node --test tests/ci/merge-gate.test.mjs`.
