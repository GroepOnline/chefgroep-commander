---
title: SIGTERM receipt file is created before it is written, so a load-starved fixture fails a correct product
date: 2026-11-12
category: ci
module: packages/jobs-native-runner
problem_type: ci-failure
component: testing
severity: medium
applies_when:
  - node-compat fails in "native stdin closed-stdin-live is a bounded rejection instead of an unhandled EPIPE"
  - the assertion reports an empty signals.log while the rejection code NATIVE_CLEANUP_PENDING was correct
  - the failure repeats on a shared 2 vCPU runner slot instead of a dedicated host
tags:
  - ci-failure
  - test-fixture
  - signals
  - node-compat
  - timing
---

# The SIGTERM receipt raced the SIGKILL grace window

Observed 2026-11-12 on PR #529, CI run 43213370624 attempts 1 and 2, job
`node-compat`, step "Verify minimum supported Node runtime".
`tests/jobs/native-runner.test.mjs` failed only for `closed-stdin-live`:

    AssertionError: The input did not match the regular expression /SIGTERM/. Input: ''

The driver had already rejected with `NATIVE_CLEANUP_PENDING`, so the product
sent `SIGTERM` and escalated after `KILL_GRACE_MS` (250 ms). Main passed the same
test twice the same morning, and the focused file passed five consecutive local
runs on the minimum Node 22.22.1.

## Root cause

The fixture's signal handler used `fs.appendFileSync(signalFile, 'SIGTERM\n')`.
That creates the file and writes it in two steps. When the shared runner slot
preempts the handler between `open` and `write` for longer than the 250 ms
grace, the parent's `SIGKILL` lands first: the file exists, stays empty, and a
correct cleanup is reported as a false failure. The same synthetic load also
shows the sibling `early-exit` mode flipping to `NATIVE_CLEANUP_PENDING` when the
driver itself is starved, so the fixture must never depend on sub-second
scheduling.

## Fix

Open the receipt once at fixture startup and let the handler issue one
`fs.writeSync`. A write to a regular file is not interruptible by `SIGKILL`, so
the receipt now means exactly "the handler ran". The assertion is unchanged: the
file must still contain `SIGTERM` before the process is gone, and no retry,
sleep or catch was added.

## Local preflight

Run the focused file under contention rather than alone:

    for i in 1 2 3 4 5 6 7 8; do
      node --test --test-reporter spec --test-name-pattern="native stdin" \
        tests/jobs/native-runner.test.mjs > /tmp/native-stdin-$i.log 2>&1 &
    done; wait
    grep -L 'fail 0' /tmp/native-stdin-*.log

An empty result is expected. Any `closed-stdin-live` failure with an empty
`signals.log` means the receipt regressed to open-then-write. Do not raise
`KILL_GRACE_MS` or widen the assertion to make the lane pass.
