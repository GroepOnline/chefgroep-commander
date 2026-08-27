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

- `cargo test --workspace`: 9 native tests green;
- release build of `commanderd`: green;
- full Node suite: 146 tests green plus convergence contract;
- lint and `git diff --check`: green;
- real release-binary smoke through `runWithCommanderd` returned protocol v1 `exited`, exit code 0;
- smoke target PID `519006` reported shell parent PID `519005`, proving an intermediate native `commanderd` parent rather than direct Node ownership;
- persisted native ledger recorded `job-platform` with PID/PGID `519006` and terminal state `exited`.

## Boundary still open

This slice moves synchronous `machine.run` onto the native path when explicitly enabled. Async `machine.task` start/status/cancel remains on the Node supervisor until a persistent native lifecycle/RPC seam can preserve its nonblocking contract without regressing restart/cancel semantics. Search remains transitional under CHE-197.
