# Phase 2 recovery verification

**Base:** `origin/main@9690c95c92d9440b966a0ff302b5ae995c923945`  
**Worktree branch:** `fix/recovery-verification-isolation`  
**Scope:** semantic recovery review and isolated regression checks; no runner, fleet,
release, or production mutation.

## Recovered behavior decision

| Archived branch or topic | Current behavior verified | Recovery decision |
| --- | --- | --- |
| `review/pr96-fix` | Its `machine.job` cancel was best-effort only. Current terminal jobs remain queryable and durably recorded, but cancel could attempt a stale process-group id. | Fixed current supervisor: an exited job now returns `false` before any signal attempt; its terminal ledger receipt remains intact. |
| async execution scheduler | Bounded speculation, taint propagation, durable allowlisted receipts, verification deadlines, and reverse verified rollback are present on current main. | No code imported. |
| execution workspace adapter | Current `guardedRevert` adds pre-image, displaced-inode, intent and fsync recovery protections absent from the archive. | No code imported; current implementation is stricter. |
| request-scoped budget | Current policy leases reset request wall-time/step counters while preserving shared rate limits. | No code imported. |
| placement lease renewal | Current renewal revalidates capability state and original placement constraints without target substitution. | No code imported. |
| snapshots | Current snapshots reject escape paths and workspace rollback preserves concurrent drift through guarded reverts. | No code imported. |
| unique-prune safety | Current classifier proves two-dot uniqueness and rejects destructive pruning for rewrite/deletion-only cases. | No code imported. |
| fleet inventory | Current code requires source SHA plus artifact digest and treats unavailable or malformed evidence as a promotion block. | Local loopback probe suite remains unproven in the network-disabled sandbox. |
| release readiness | Current publish gate validates version/tag/manifest/digest/ancestor identity and selects rollback by SemVer, including monotonic release rejection. | No code imported. |

## PR96 regression

`JobSupervisor.cancel()` previously accepted a completed in-memory job. Its former
PGID may be reused by the operating system, so a delayed cancel must never probe or
signal that identifier. The new isolated regression repoints a completed job at the
test process and uses signal `0`: the pre-fix path would report success, while the
fixed path returns `false`. The test also proves the durable `exited` ledger entry is
retained. Terminal receipts are history, not live process authority.

## Local evidence

All passing checks ran with clean environment variables, a private `/tmp` and HOME,
read-only source binding, and Bubblewrap network isolation:

- `tests/jobs/runtime-ledger.test.mjs`: 4 passing, including the new terminal-cancel regression.
- Scheduler/workspace/snapshot/guarded-revert/lease/budget/release focused suites: 82 passing.
- Earlier combined recovery selection: 147 passing. One unrelated classifier fixture failed because
  `git clone --local` could not spawn `git-upload-pack` inside the PID/network-isolated Bubblewrap
  namespace (`fatal: unable to fork`). It is a sandbox-runtime limitation, not a product assertion;
  the surrounding unique-prune tests passed. It must be rerun on an approved isolated CI lane.

## Evidence limits

No current trusted Commander CI runner is available, so no exact-head CI result
exists. Fleet-inventory tests that require a loopback HTTP fixture were not claimed
as passed because the isolated network namespace cannot bring `lo` up without
additional privileges. No immutable artifact, release publication, canary, rollback,
host health, or live runtime result follows from these source checks.
