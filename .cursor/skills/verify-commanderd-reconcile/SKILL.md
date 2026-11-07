---
name: verify-commanderd-reconcile
description: >-
  Model-check commanderd supervise startup before editing the native orphan
  reconcile. Use when a change touches RuntimeLedger::reconcile_native_orphans,
  RuntimeLedger::reconcile, or supervise::run_stdio.
owner: chefgroep
plane: company-control
domain: agent-runtime
role: verification
invocable-by:
  - user
  - agent
disable-model-invocation: false
last_reviewed: '2026-11-07'
---

# Verify commanderd reconcile

One property, one harm. After `supervise::run_stdio` marks the ledger ready, a job that was `running` and owned by `commanderd` is `lost`, even when its pid still exists. The daemon cannot reattach that process. Leaving it `running` tells the next caller the job is live.

`RuntimeLedger::reconcile` is the other function. It keeps a running job whose pid still exists. `main` uses it for the `reconcile` subcommand. `run_stdio` must not.

## Coverage

| Check                            | Code                                                                                                                                                                                                                 |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NativeCleared`, `NodeUntouched` | `RuntimeLedger::reconcile_native_orphans` in `crates/commanderd/src/runtime.rs`                                                                                                                                      |
| Call site                        | `supervise::run_stdio` in `crates/commanderd/src/supervise.rs` calls `reconcile_native_orphans` before ready                                                                                                         |
| Contrast                         | `reconcile` in `crates/commanderd/src/main.rs` calls `RuntimeLedger::reconcile`                                                                                                                                      |
| Job outcomes                     | `native_orphan_restart_matches_the_holding_rules` in the same `runtime.rs` test module. Four rows: native running becomes lost; native exited stays; a node-owned running job stays; an ownerless running job stays. |

`sync_commit: 04611ba6d320e9510eee1c1d632ee39bb5a5149f`

That commit holds `reconcile_native_orphans` and the four-row test this model describes. Move `sync_commit` forward only after `node .cursor/skills/verify-commanderd-reconcile/helpers/check.mjs` has been run against the new tree and the model still names the same functions. A later commit that only changes this line is not a recheck.

## Run

From the repository root, with Java and `tla2tools.jar` 1.7.4:

```sh
JAVA=/usr/bin/java TLA2TOOLS=/tmp/tla2tools.jar node .cursor/skills/verify-commanderd-reconcile/helpers/check.mjs
```

Set `JAVA` and `TLA2TOOLS` to wherever those two live. The script runs TLC on `Reconcile.cfg` and `ReconcileBroken.cfg`, then `cargo test -p commanderd --lib native_orphan_restart_matches_the_holding_rules --locked`. It also requires `supervise::run_stdio` to call `reconcile_native_orphans`.

Exit 0 means `NativeCleared` and `NodeUntouched` hold, the broken config violates `NativeCleared`, and the Rust test agrees. A line starting with `FINDING` is a real gap in the current function, not a license to edit the model until TLC is quiet.

Read every TLC result with `/statechart`. Do not copy that skill's commands into this one.

## What a failure means

- `source latch failed` or the Rust test panics with `left: Running` and `right: Lost`: `reconcile_native_orphans` no longer marks every native running job lost. That is the break this skill guards. Restore the mark, or change the model in the same commit if the product decision changed.
- `unexpected invariant failure: NativeCleared` on `Reconcile.cfg`: the model itself no longer says a native running job becomes lost. Do not flip `BROKEN` to hide it.
- `broken config did not violate NativeCleared`: the planted mistake (keep the job when the process is alive) is gone. Put it back in `lostNow`.
- `FINDING TaskFollows`: expected on the current function. See the finding below. Do not delete the invariant.

## Finding

`TaskFollows` does not hold. `reconcile_native_orphans` inserts a job id into `lost_job_ids` only when this call flips that job from `running`. A task that is already `running` and linked to a job that is already `exited` or `lost` stays `running`. After ready, that task still looks live.

Shortest stored state: one job `lost`, owner `native` or `node`, one linked task `running`. Supervise runs. The job is skipped. The task is unchanged.

`RuntimeLedger::reconcile` would mark that task lost, because it keeps a running task only when its job is still running. The two entry points disagree. This skill does not change the function.

## Scope

One job and one task. Phases are `running`, `exited`, and `lost`. Owner is `native` (`runtime_owner == "commanderd"`) or `node`. `alive` is only the planted mistake. The model does not include process-group signals, the ledger file, device-id mismatch, or `reconcile`'s pid lookup. A pass is this model plus those four job rows, not the whole daemon.
