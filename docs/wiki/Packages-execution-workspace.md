# Workspace adapter

## Purpose

This adapter connects workspace.patch to the execution coordinator. It verifies content after application and after rollback using durable snapshot receipts.

## Receipt-driven behavior

`WorkspaceExecutionAdapter` in `packages/execution-workspace/src/index.js` requires a workspace transaction engine and an input resolver. The coordinator stores an opaque `input_ref`; the resolver supplies the scoped operation input.

Apply calls the transaction engine and requires an applied mutation with a snapshot ID. Known precondition denials become `OperationNotAppliedError`. Other failures retain uncertainty because a write may already have happened.

Verification loads the one-file snapshot and compares the actual file hash with its recorded post-image hash. Rollback first refuses divergent current bytes, then restores the pre-image through guarded recovery. A separate rollback verifier checks the result.

## Modification

Keep this package narrow: it supports the workspace patch action, not arbitrary command compensation. Add tests for failure after application, stale state before rollback and receipt mismatch before introducing another mutation shape.

See [coordinator](Packages-execution.md), [files](Packages-files.md) and [snapshots](Feature-Snapshots-and-Search.md).

## Key source files

| File | Purpose |
| --- | --- |
| `packages/execution-workspace/src/index.js` | Apply/verify/recover handler adapter |
| `tests/execution/workspace-adapter.test.mjs` | Adapter failure and recovery behavior |

## Scope and history

1 source file; tests live in the shared execution suite rather than a same-named test directory. See [measurement limits](By-the-Numbers.md).
