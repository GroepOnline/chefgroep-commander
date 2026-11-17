---
title: A 250 ms SIGKILL grace is shorter than a busy runner schedules a signal handler, so a correct cleanup fails node-compat
date: 2026-11-12
category: ci
module: packages/jobs-native-runner
problem_type: ci-failure
component: testing
severity: medium
applies_when:
  - node-compat fails in "native stdin watchdog-exit" or "native stdin closed-stdin-live is a bounded rejection instead of an unhandled EPIPE"
  - the assertion reports an empty signals.log while the rejection code NATIVE_CLEANUP_PENDING was correct
  - the failure repeats on a shared 2 vCPU runner slot instead of a dedicated host
tags:
  - ci-failure
  - test-fixture
  - signals
  - node-compat
  - timing
---

# The SIGTERM receipt raced both the write and the signal handler

Observed 2026-11-12 on PR #529 (CI run 43213370624, attempts 1 and 2, job
`node-compat`, step "Verify minimum supported Node runtime") and again on PR
#534 (run 43233295736, job 131259131847) after the first attempt at a fix.
`tests/jobs/native-runner.test.mjs` failed with:

    AssertionError: The input did not match the regular expression /SIGTERM/. Input: ''

The driver had already rejected with `NATIVE_CLEANUP_PENDING`, so the product
sent `SIGTERM` and escalated after `KILL_GRACE_MS`. Main passed the same test on
the same morning, and the focused file passed five consecutive local runs on the
minimum Node 22.22.1.

## Root cause

The first theory was the receipt file only: the fixture used
`fs.appendFileSync(signalFile, 'SIGTERM\n')`, which creates the file and writes
it in two steps, so a preemption between `open` and `write` past the grace left
an empty file. Preopening the receipt and issuing one `fs.writeSync` removed
that window, but the failure returned in `watchdog-exit` mode: the file existed
and stayed empty without any handler activity.

The remaining cause is the grace itself. `KILL_GRACE_MS` was 250 ms, while a
Node controller can only service `SIGTERM` by waking its event loop and running
a JS handler. On a shared 2 vCPU runner slot that wakeup regularly exceeds
250 ms, so the product sends `SIGKILL` before the handler can run. The product
behaves correctly — bounded cleanup with a recorded pending state — and the
test misreports it as a lost signal.

## Fix

- Raise `KILL_GRACE_MS` to 1 000 ms, matching `WATCHDOG_SIGKILL_GRACE_MS` in
  `packages/screen`. A grace shorter than a scheduling delay makes the graceful
  path unusable in production too.
- Accept an explicit bounded `killGraceMs` (0–60 000, integer) in
  `runWithCommanderd` and let the fixture tests pass 2 000 ms. The assertion is
  unchanged: the receipt must still contain `SIGTERM` before the controller is
  gone. No retry, sleep or widened match was added.
- Keep the preopened receipt with one `fs.writeSync`, so once the handler runs
  the write cannot be interrupted by the escalating `SIGKILL`.

The `early-exit` classification race is a separate defect: it depends on whether
the driver observes EPIPE before its own watchdog and is tracked in issue #533.

## Local preflight

Run the focused file under contention rather than alone:

    for i in 1 2 3 4 5 6 7 8; do
      node --test --test-reporter spec --test-name-pattern="native stdin" \
        tests/jobs/native-runner.test.mjs > /tmp/native-stdin-$i.log 2>&1 &
    done; wait
    grep -h '✖ native stdin' /tmp/native-stdin-*.log | sort | uniq -c

Receipt failures (`watchdog-exit`, `closed-stdin-live`) must not appear. An
`early-exit` failure is #533, not a regression in the receipt. Do not lower the
grace or widen the receipt assertion to make the lane pass.
