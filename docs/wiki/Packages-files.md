# Files and workspaces

## Purpose

The files package provides atomic text mutation, pre-image snapshots and Git-workspace guards. It prevents stale writes when callers supply the appropriate hash, fingerprint and lease preconditions.

## Transaction flow

`FileEngine` in `packages/files/src/engine.js` resolves and authorizes paths, checks optional expected hashes, validates exact replacement counts and prepares a snapshot before committing. `packages/files/src/atomic-write.js` implements temporary-file, fsync and rename semantics. Dry runs return a diff without writing or creating a snapshot.

`WorkspaceGuard` in `packages/files/src/workspace-guard.js` identifies Git workspaces and validates leases/fingerprints. `WorkspaceTransactionEngine` in `packages/files/src/workspace-transaction.js` exposes bounded read/list/search/patch/snapshot/revert operations. Paths are workspace-relative and symlink traversal is rejected.

## Bounds and recovery

Workspace reads cap at 1 MiB, listings at 1,000 entries, searches at 500 matches and snapshots at 100 files. The workspace search path uses Git file inventory and is distinct from the native recursive-search adapter.

`SnapshotStore` in `packages/files/src/snapshot.js` stores content-addressed pre-images. Revert is itself a mutation. The execution adapter uses guarded one-file recovery to avoid overwriting unrelated intervening edits. Do not infer multi-file atomicity from atomic single-file replacement.

## Modification

Change path checks, hashes and recovery tests together. Do not weaken empty-directory allowlists or write into vendor state. See [snapshots and search](Feature-Snapshots-and-Search.md) and [workspace adapter](Packages-execution-workspace.md).

## Key source files

| File | Purpose |
| --- | --- |
| `packages/files/src/engine.js` | Write/edit/revert orchestration |
| `packages/files/src/atomic-write.js` | Atomic file replacement |
| `packages/files/src/snapshot.js` | Node pre-image store |
| `packages/files/src/workspace-guard.js` | Git identity and lease checks |
| `packages/files/src/workspace-transaction.js` | Bounded workspace operations |
| `packages/files/src/guarded-revert.js` | Conflict-aware recovery |

## Scope and history

12 source files and 14 test-tree files; file ratio 1.17. See [measurement limits](By-the-Numbers.md).
