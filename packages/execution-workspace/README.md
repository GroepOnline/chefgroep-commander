# `@chefgroep/commander-execution-workspace`

Concrete `workspace.patch` handlers for `ExecutionRuntime`.

This package bridges the transport-independent execution scheduler to the
existing `WorkspaceTransactionEngine`. It does not add a second file engine,
lease model, snapshot store, or transport surface.

Operation input stays outside the execution ledger behind `input_ref`. The
adapter resolves that reference only when a handler executes. Applied receipts
persist only the existing durable `snapshot_id` reference.

Verification derives the expected postcondition from immutable snapshot
metadata and re-observes the file. Rollback is refused when the current hash no
longer matches the applied snapshot post-hash, preventing speculative recovery
from overwriting unrelated concurrent changes.
