# `@chefgroep/commander-execution`

First-party execution semantics shared by Commander transports and adapters.

This package owns bounded optimistic execution, asynchronous verification,
dependency barriers, taint propagation and rollback receipts. It does not own
transport, concrete file/process mutations or model planning.

Core rule: `applied` is not `verified`. A later operation may start from an
`applied` dependency only when the operation contract allows speculation and
the execution remains inside `max_speculative_depth`.

Side effects are explicit and fail closed:

- `reversible`: requires `rollback.mode=pre_image` and a durable snapshot or
  pre-image reference before the operation can become `applied`;
- `compensatable`: requires a named compensation action at admission;
- `irreversible`: never speculative and defaults to verified dependencies.

The ledger is durable evidence storage, not yet crash-resume authority. A later
reconcile slice must validate persisted records against observed world state
before resuming execution after a daemon restart.
