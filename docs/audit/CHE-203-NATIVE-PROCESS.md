# CHE-203 native process ownership evidence

Issue: [CHE-203](https://linear.app/chefgroepp/issue/CHE-203/commander-m41b-native-process-supervisor-and-child-process-ownership)

## Landed in this slice

- native `NativeProcessSupervisor` in `crates/commanderd/src/process.rs`;
- dedicated child process group (`setpgid`) with SIGTERM -> SIGKILL cancellation;
- bounded stdout/stderr rings and absolute cursors;
- stdin write, snapshot/refresh and `exit`/`regex`/`idle`/`timeout` wait primitives;
- runtime-ledger update on spawn, exit, signal and cancellation;
- `commanderd run-json` one-shot native execution seam;
- gateway opt-in via `nativeCommanderdPath` / `COMMANDER_COMMANDERD_BIN`;
- policy/env/session preparation stays before the native boundary;
- no OpenAI, tunnel, vendor Desktop Commander or Supabase dependency is introduced.

## Evidence

Platform build host: `chef-platform-aws-01`.

- `cargo test --workspace`: 10 native tests green;
- release build of `commanderd`: green;
- full Node suite: 153 tests green plus convergence contract;
- lint and `git diff --check`: green;
- real release-binary smoke through `runWithCommanderd` returned protocol v1 `exited`, exit code 0;
- smoke target PID `519006` reported shell parent PID `519005`, proving an intermediate native `commanderd` parent rather than direct Node ownership;
- persisted native ledger recorded `job-platform` with PID/PGID `519006` and terminal state `exited`.

## Remaining CHE-197 boundary

Synchronous `machine.run` plus `machine.task` `run/start/status/cancel` now have native execution paths when `commanderd` is explicitly enabled. The Node supervisor remains a compatibility fallback when native execution is not configured. Native search ownership remains transitional under CHE-197 and is the next convergence slice.

## Persistent native task lifecycle slice

- `commanderd supervise-json` keeps native child handles/process groups alive behind a newline-delimited local control channel; commands/prompts remain on stdin, not argv.
- `NativeTaskRunner` preserves `machine.task` `run/start/status/cancel` while the target agent process is spawned by `commanderd`, not Node.
- Gateway regression proves `machine.task` selects the persistent native runner automatically when `nativeCommanderdPath` plus persistent state are configured.
- Native task state uses its own runtime ledger to avoid concurrent Node/Rust writers during the transitional period.
- On `commanderd` restart, only records marked `runtime_owner=commanderd` are eligible for orphan cleanup; transitional Node jobs are never killed by native reconciliation.
- A native job that survived a daemon crash is not falsely considered resumable: its PGID is killed and linked running tasks become `lost`.

Platform E2E on `chef-platform-aws-01`:

- normal async task: `DONE done`, native target PID `539912`;
- cancel: `CANCEL rejected`, target PID `539927` confirmed gone;
- forced `SIGKILL` of the persistent `commanderd`: restart reported exactly `jobs_checked=1`, `process_groups_killed=1`, `jobs_lost=1`, `tasks_lost=1`; target PID `539932` confirmed gone;
- current release binary SHA-256 after lifecycle hardening: `bacbca09845ce1fc117a48f03c4dd7a9f0cd8a7acc80ee7047b33111526d113b`.
