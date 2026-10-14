# Snapshots and search

## Purpose

Commander separates reading/searching from mutation and recovery. A safe edit identifies the workspace, checks ownership and stale state, captures a pre-image, then verifies the result.

## Workspace workflow

1. Identify or inspect the explicit device/workspace.
2. Claim a finite owner lease for mutating work.
3. Read bounded content and record the workspace fingerprint and content hash.
4. Patch with owner, lease, expected fingerprint and replacement preconditions.
5. Retain snapshot and audit references; use guarded revert if recovery is needed.

`packages/files/src/workspace-transaction.js` rejects absolute workspace paths and symlink traversal. Its search uses Git file inventory and bounded file reads. This is different from the recursive native regex search exposed through the compatibility search manager.

## Search backends

`packages/jobs/src/native-search.js` invokes `commanderd search-json`. `crates/commanderd/src/search.rs` implements embedded recursive search without an external ripgrep binary. `packages/jobs/src/search-pattern.js` checks a portable JavaScript/Rust regex subset; look-around, backreferences and dialect-only constructs are not portable input.

The Node walker in `packages/jobs/src/node-search-fallback.js` is for an unconfigured native backend. A configured native failure must not silently switch implementations. Result limits and invalid-pattern behavior need parity tests.

## Recovery limits

The Node file engine and Rust snapshot store both preserve pre-images, but they are separate implementations. The gateway currently composes the Node engine. Atomic replacement of one file does not mean a batch is globally atomic. Expected hashes are optional at the low-level file API; callers must supply them when detecting stale content matters.

The file package has 12 source and 14 test-tree files; native snapshot tests are inline Rust tests and are not represented by that ratio.

## Key source files

| File | Purpose |
| --- | --- |
| `packages/files/src/workspace-transaction.js` | Workspace operations and bounds |
| `packages/files/src/engine.js` | Atomic mutation coordination |
| `packages/files/src/guarded-revert.js` | Conflict-aware restoration |
| `crates/commanderd/src/snapshot.rs` | Native snapshot library |
| `crates/commanderd/src/search.rs` | Native search engine |

See [files](../packages/files.md), [workspace verification](../packages/execution-workspace.md) and [testing](../development/testing.md).
