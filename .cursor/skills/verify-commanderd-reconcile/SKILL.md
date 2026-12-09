---
name: verify-commanderd-reconcile
description: >-
  Model-check commanderd supervisor restart and verify the matching Rust state
  table, startup quarantine, and live child ownership. Use when changing the
  native ledger, supervisor entry points, process cleanup, or verification gates.
---

# Verify commanderd reconcile

Keep native-owned running jobs fail-closed on supervisor restart: `commanderd`
cannot reattach their child handles or stdio. Mark those jobs lost even when the
PID still exists, persist `cleanup_pending: true`, and never signal a historical
PGID. Preserve Node-owned and ownerless jobs. Keep a running task
only when it has a linked job that is still running after reconciliation; mark
it lost when its job is terminal, missing, or unassigned. Preserve terminal tasks.

All entry points use this native rule: `reconcile`, `run-json`, and
`supervise-json`. Ordinary reconciliation may retain a Node-owned or ownerless
job whose PID exists. `supervise::run_stdio` must persist reconciliation before
emitting ready. Ready means the transport is available; a pending cleanup marker
still prohibits new spawns and new running tasks. Runtime inspection and terminal
task updates remain available. The marker survives repeated restart and shutdown.

Live ownership is separate: observe an owned child with POSIX `waitid` and
`WNOWAIT`, signal its group while the unreaped leader pins the process ID, then
reap with `Child::wait`. An ownership-probe error cannot authorize a group signal.
Never use `Child::try_wait` before the final group signal: it can reap the leader.

## Verify a change

Run on the Linux fleet/CI build environment, in accordance with repository native
build rules. Use Java and the official `tla2tools.jar` 1.7.4 release:

- Release: <https://github.com/tlaplus/tlaplus/releases/tag/v1.7.4>
- SHA-256: `936a262061c914694dfd669a543be24573c45d5aa0ff20a8b96b23d01e050e88`

Set `JAVA` and `TLA2TOOLS` to their verified local paths, then run from the root:

```sh
npm run check:reconcile -- --write-evidence
```

The helper checks the JAR digest, a structural call-site latch, the faithful
model, three independent negative controls, and six exact named Rust tests. It
bounds each process, removes its TLC temporary directory, and exits nonzero on
any unexpected result. `--write-evidence` updates the source fingerprint only
after every check passes and the sources are unchanged during verification.
Without that flag the helper reports the fingerprint without modifying files.

`source_sha256: 92c3374df8b5caeea7eea057b2a1e327c9e777dca8763e6ece95778dcfad3df4`

This fingerprint binds all tracked/native worktree inputs in `crates/commanderd`
and `crates/protocol`, Cargo manifests/lock/config, the model and configurations,
verification helpers, imported evidence helper, staging gate, and its verification
regressions. It excludes this skill receipt to avoid hashing its own fingerprint.
Stage the updated skill together with these sources. The normal Husky pre-commit
gate compares the receipt with Git's actual commit index, including `-a` and
pathspec commits. It does not parse an editor shell command. Refresh the native
benchmark baseline separately when its source inputs change.

## Checks and failure disposition

| Check                        | Required result                                                                                                                                                                                                                                 |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Reconcile.cfg`              | `NativeCleared`, `NodeUntouched`, `TaskFollows`, `TerminalTaskUntouched`, `StickyCleanup`, and `FreshWorkBlocked` all hold across two startups.                                                                                                 |
| `ReconcileBroken.cfg`        | Fail `NativeCleared`: the planted mistake retains a native job when its PID exists.                                                                                                                                                             |
| `ReconcileTaskBroken.cfg`    | Fail `TaskFollows`: the planted old implementation only loses tasks for jobs flipped on this call.                                                                                                                                              |
| `ReconcileCleanupBroken.cfg` | Fail `StickyCleanup`: the planted mistake derives quarantine only from jobs lost on the current startup.                                                                                                                                        |
| Source latch                 | Require a direct top-level `reconcile_native_orphans()` statement and persistence of the same receiver before `ReadyEvent`; reject deferred closures, macros, conditionals, comments, and literals.                                             |
| Rust state table             | Run exactly `runtime::tests::native_orphan_restart_matches_the_holding_rules`, with 1,152 owner/PID/job/task/link combinations, marker assertions, and idempotence checks.                                                                      |
| Rust ownership               | Exact tests prove exit observation leaves a child waitable, a moved child group cannot authorize a signal, loss of ownership blocks new work, and a historical PGID never signals the separate test-owned process group.                        |
| Actual startup               | The `startup_quarantine` integration test runs the real binary: persist-before-ready visibility, three restarts, runtime readback, denied spawn/running task, `run-json` rejection, and explicit offline repair after verified fixture cleanup. |

Treat any faithful-model violation, including `TaskFollows`, as a failure to fix.
Never whitelist a known invariant failure or remove a negative control to obtain
a passing result. Inspect the counterexample and the implementation together.
Keep each planted model restricted to its intended invariant so another failure
cannot mask whether that negative control works. Every Rust selection must report
its exact test name and one passed test; zero selected tests is a failure.

## Scope

Model one job and one task, all eight runtime phases, three ownership classes,
existing/missing/unassigned task links, and the persisted cleanup marker across
two startups. `alive` exercises the native PID mistake. OS process identities,
signals, concurrent writers, and file durability are outside the model. Real Rust
process and startup tests cover the narrower executable contracts separately.
The Rust state table never signals a real PID. The source latch is a conservative
structural check, not a Rust semantic proof; inspect startup control flow as well.

## Temporary operator recovery

There is no job cleanup-acknowledgement endpoint. Do not clear quarantine merely
because a numeric PID/PGID is absent or still exists. Stop the supervisor and all
writers of that ledger, preserve the ledger as an audit/recovery copy, independently
identify and safely clean up any surviving workload, then update only the verified
job's `cleanup_pending` to false and record the verification in `reason`. Preserve
the lost job and task history. Restart and check both the pending count and runtime
records before submitting work. Do not restore the legacy unverified reason code,
which intentionally migrates back into quarantine. This is a temporary manual
recovery limitation until an OS ownership/isolation backend can prove safe cleanup.

POSIX ownership reference: <https://man7.org/linux/man-pages/man2/waitid.2.html>.
