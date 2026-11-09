# Daemon

## Purpose

commanderd is the native device runtime. It supervises process groups, reconciles durable state and performs embedded search; its Rust library also contains content-addressed snapshots.

## Entry points

| Mode | Contract |
| --- | --- |
| `reconcile --state … --device …` | Load, reconcile and persist a device ledger. |
| `search-json` | Read one search request from stdin and emit JSON. |
| `run-json` | One native command, currently exit waiting only. |
| `supervise-json --state … --device …` | Long-lived JSON-lines supervisor. |

These modes are implemented in `crates/commanderd/src/main.rs`. There is no public network listener in this entry point.

## Supervision and recovery

`NativeProcessSupervisor` in `crates/commanderd/src/process.rs` launches either literal executable/arguments or a shell path, clears the child environment, pipes standard streams and creates a POSIX process group. This is not evidence of a full terminal-emulator PTY. Cancellation and deadline cleanup operate on groups, not only the leader PID.

`crates/commanderd/src/supervise.rs` handles spawn, snapshot, stdin, cancellation, task records and runtime queries. Startup reconciles native orphans; EOF shuts down owned processes. A durable record surviving restart is not a surviving interactive process.

The snapshot store in `crates/commanderd/src/snapshot.rs` uses SHA-256 blobs and directory-relative, symlink-resistant target access. Partial revert failures can carry recovery receipts. The gateway currently uses the Node file engine, so do not assume all Rust storage APIs are exposed through MCP.

## Modification

Change native request handling and `packages/jobs/src/commanderd-client.js` together. Run Rust gates only on approved fleet/CI. See [jobs](Packages-jobs.md), [snapshots and search](Feature-Snapshots-and-Search.md) and [deployment](Deployment.md).

## Key source files

| File | Purpose |
| --- | --- |
| `crates/commanderd/src/main.rs` | CLI mode dispatch |
| `crates/commanderd/src/process.rs` | Native process groups and output |
| `crates/commanderd/src/supervise.rs` | JSON-lines protocol |
| `crates/commanderd/src/runtime.rs` | Durable runtime state |
| `crates/commanderd/src/snapshot.rs` | Native pre-images and revert |
| `crates/commanderd/src/search.rs` | Embedded recursive search |

## Scope and history

7 Rust source files (about 5,400 physical lines across the two crates combined). Rust tests are inline, so the external-test-file ratio is not meaningful. See [measurement limits](By-the-Numbers.md).
