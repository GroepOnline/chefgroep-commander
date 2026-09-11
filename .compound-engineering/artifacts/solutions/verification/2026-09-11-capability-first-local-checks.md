---
module: validation
problem_type: environment-and-workflow
tags: [node, ci, recovery, local-verification]
---
# Check capabilities before expensive validation

## Observed failure

During the 2026-09-11 foundation recovery, ambient Node 26/npm caused artifact
fixtures to fail with EALLOWSCRIPTS. The installed distro Node 22.22.1 exposed
SQLite FTS5 but was built without TypeScript stripping, so its version alone
was not sufficient. Two full local suites then spent fifteen minutes repeating
artifact installs while the declared CI lane already owned those same gates.
The local runs were stopped and their process groups were verified empty.

The foundation code subsequently passed all 714 tests on both CI Node versions,
plus native, security, quality and artifact-smoke gates in run 34553514954.
An additional CodeQL failure after merge proved that the analysis workflow also
needed an explicit Node setup step; PR #82 fixes that, rather than relying on
whatever Node a self-hosted runner happens to expose.

## Owning fix

`scripts/local-verify.mjs` probes actual SQLite FTS5 and TypeScript support
before executing explicitly named local tests. It does not start the full Node
suite, native builds or artifact installers. The regression disables type
stripping and requires preflight to fail before tests start.

For local iteration:

```bash
node scripts/local-verify.mjs --check
node scripts/local-verify.mjs tests/gateway/app-surface.test.mjs
```

Use the existing CI workflow once the integrated change is ready for its full
required gates. New commits require fresh CI evidence; repeated unchanged local
runs do not add that evidence. Do not change global Node/npm configuration as a
side effect of diagnosing a repository test environment.

## Other lessons from this recovery

- An ahead commit count after squash merge is not missing product behavior.
  Compare residual hunks against current code; the recovery found one missing
  verifier filter, while other historical hunks removed later rollback guards.
- A timing regression must fail under the old faulty behavior. PR #81 replaced
  a sleep-until-after-exit test with a controlled clock and an unfinished job.
- Agent transport failures are not worker progress. The initial routes failed
  encrypted tool-output decoding; another provider rejected native custom tools.
  A compatible Azure GPT-6 route then completed three parallel lanes. Distinguish
  provider/protocol failure from task failure, use the verified native catalog,
  declare disjoint file ownership and reuse threads. Do not repeat the same failed
  route or change model configuration to force it through.
- Read-only metadata needs behavioral proof: Git status can execute a configured
  fsmonitor hook. A real marker-writing hook reproduced this during app review;
  workspace inspection now disables fsmonitor and optional index locks.
- A CI wait is not an implementation result. Report changed evidence and the
  concrete remaining gate; repeated waiting messages obscure delivered work.

These are repository validation lessons, not permission to start background
learning, change model configuration or mine additional sessions.
