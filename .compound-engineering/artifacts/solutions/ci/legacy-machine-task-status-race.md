---
title: A fixed delay races both legacy task status observations
date: 2026-12-16
category: ci
module: gateway-machine-task
problem_type: ci-failure
component: testing
severity: medium
tags: [ci-failure, test-fixture, node-tests, node-compat]
---

# Observe running before allowing the fake task to finish

[Job 153227626069](https://github.com/GroepOnline/chefgroep-commander/actions/runs/49726459993/job/153227626069)
reported a failure in the legacy start/status/cancel case before the job
timed out. The final assertion detail was not printed. Both transitions
independently race the original sleeps in local reproductions on both CI
Node versions:

- Delay the first status RPC by 475 ms. The 200 ms agent finishes before
  that request observes it running.
- Delay the agent's output by 600 ms. The 350 ms wait finishes before the
  gateway can report completion.

Keep the process alive with a file in its own temporary working directory,
observe running, remove the file, then poll only while the result is still
running. A bounded deadline, explicit task budgets, exact output, cancellation
and unknown-task assertions keep failures visible. A failed agent or wrong
output must still fail the test. No production timer or workflow budget
changes.

Run `node scripts/local-verify.mjs tests/gateway/machine-task.test.mjs`
with each pinned CI runtime. For a scheduling stress check, introduce either
delay above in a disposable copy of the test; verify both delays together
and the two failure controls as well.
