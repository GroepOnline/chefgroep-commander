---
title: Canary dual-path round-trip times out under a 15s wall clock on shared runners
date: 2026-11-13
category: ci
module: tests-deploy-canary
problem_type: ci-failure
component: testing
severity: medium
applies_when:
  - node-tests fails in "real gateway and exact stdio executable round-trip the workspace on both paths (task-only fixture)"
  - the message is "test timed out after 15000ms" with observed duration around 24s
  - the same step has already failed once on an unrelated PR or pre-push
tags:
  - ci-failure
  - test-fixture
  - canary
  - timeout
  - node-tests
---

# Canary round-trip needs more than 15s on shared runners

Observed 2026-11-07 on a Cloud Agent pre-push (suite cancelled one test after
~24.5s) and again 2026-11-12 on PR #534 CI run 43246458318 `node-tests`. Both
times `tests/deploy/canary-runtime-collector.test.mjs` reported:

    test timed out after 15000ms

The test body starts a real gateway, an HTTP MCP client, and the exact stdio
launcher against the same fixture workspace. Assertions stayed green when the
wall clock allowed the path to finish; only the timeout cancelled the case.

## Root cause

The fixture budget is a dual live control-plane path, not a unit stub. Fifteen
seconds is shorter than cold gateway plus stdio round-trip on a shared runner
slot. Raising the wall clock does not relax pass/fail assertions.

## Fix

Set the test timeout to 60 000 ms and leave the artifact assertions unchanged.
Focused local check:

    node scripts/local-verify.mjs tests/deploy/canary-runtime-collector.test.mjs

Do not skip, delete, or weaken the round-trip assertions to turn CI green.
