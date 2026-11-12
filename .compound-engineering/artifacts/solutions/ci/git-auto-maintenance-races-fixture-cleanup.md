---
title: Detached git auto maintenance outlives a fixture commit and races recursive cleanup (ENOTEMPTY)
date: 2026-11-10
category: ci
module: commanderd-staging-tests
problem_type: ci-failure
component: testing
severity: medium
applies_when:
  - node-compat or node-tests fails with ENOTEMPTY from fs.rmSync on a temporary git fixture
  - the failing test made a successful git commit inside a throwaway repository
  - the runner git is 2.47 or newer, where auto maintenance after commit runs detached
tags:
  - ci-failure
  - git-maintenance
  - test-fixture
  - teardown
  - node-compat
---

# Detached git auto maintenance races temporary fixture cleanup

Observed 2026-11-09 on PR #524 (`f96c601e`), CI run 42674980123 attempt 1,
job `node-compat`, step "Verify minimum supported Node runtime" (ledger issue #526).
`tests/ci/commanderd-staging.test.mjs` failed in "native commit succeeds only with
complete evidence for the same index" with
`ENOTEMPTY: directory not empty, rmdir '/tmp/commanderd-index-test-…'` from the
fixture's `t.after(() => fs.rmSync(dir, { recursive: true, force: true }))`.
Attempt 2 passed after a manual rerun; the rerun did not fix anything.

## Root cause

Every successful `git commit` starts `git maintenance run --auto` afterwards
(visible as a trace2 `child_start` even on git 2.39). Since git 2.47 that child
is started with `--detach`, so it outlives the `git commit` process that
`spawnSync` waited for and can still create files under `.git/objects` while the
recursive removal walks the directory. The runner had git 2.55.0. Only tests whose
commit succeeds are exposed; commits rejected by the pre-commit hook never reach
auto maintenance.

## Fix

Set `maintenance.auto=false` in the fixture repository before its first commit, so
no late writer is started. The cleanup stays strict: `force: true` only tolerates
ENOENT, and nothing catches or ignores removal errors.

Regression: "successful fixture commits leave no detached git maintenance writer"
runs five fixed successful commits with `GIT_TRACE2_EVENT`, asserts that no
`maintenance` (or `gc --auto`) child was started, then removes the fixture with
`fs.rmSync(dir, { recursive: true })` and asserts it is gone. The trace check is
deterministic on any git version, so it fails locally (git 2.39 included) when the
setting is removed, even though the timing race itself only reproduces with a
detaching git.

## Local preflight

Before pushing a change to a test that commits inside a temporary repository, run
the focused file through the existing preflight:

    node scripts/local-verify.mjs tests/ci/commanderd-staging.test.mjs

Other test files that commit in temporary repositories (for example
`tests/ci/graph-staging.test.mjs`, `tests/ci/release-readiness.test.mjs`) share the
exposure. Apply the same fixture setting when one of them shows this symptom; do not
add retries, sleeps or `try/catch` around cleanup.
