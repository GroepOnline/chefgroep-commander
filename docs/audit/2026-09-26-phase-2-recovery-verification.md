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

## Verification-probe isolation

`drive-mcp.mjs --isolated` creates a fresh `commander-verify-*` directory,
passes only its `state/` subdirectory as `persistDir`, restricts workspaces to
that directory, binds to `127.0.0.1:0`, and removes it after close. The helper
never defaults to `127.0.0.1:18791` any more: a non-isolated probe now requires
an explicit `--url`; `machine.run` on that URL also requires the explicit
`--allow-shared-mutation` opt-in. `scripts/local-verify.mjs` only launches
named Node test files; it does not instantiate a gateway or job ledger.

## Local evidence

All passing checks ran with clean environment variables, a private `/tmp` and HOME,
read-only source binding, and Bubblewrap network isolation:

- `tests/jobs/runtime-ledger.test.mjs`: 4 passing, including the new terminal-cancel regression.
- Scheduler/workspace/snapshot/guarded-revert/lease/budget/release focused suites: 82 passing.
- Fleet-inventory probe suite and unique-prune classifier suite: 44 passing, including
  loopback fixture probes, FIFO/symlink guards and `origin/` remote classification.
  The initial Bubblewrap command omitted the `/bin -> /usr/bin` symlink; adding that
  minimal runtime link fixed child shell and Git helper execution without exposing host state.
- Consolidated focused recovery selection: 192 passing and one expected skip because
  `target/release/commanderd` is not present or executable in this workspace. No
  native build was attempted.

## Evidence limits

No current trusted Commander CI runner is available, so no exact-head CI result
exists. No immutable artifact, release publication, canary, rollback, host health,
or live runtime result follows from these source checks.
