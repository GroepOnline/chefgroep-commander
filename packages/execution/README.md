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

`ExecutionRuntime` is the first scheduler over that coordinator. Apply and
verification handlers are injected by capability adapters; the runtime itself
never owns transport or concrete mutation code. It pipelines `applied`
dependencies up to the speculative bound, keeps independent DAG branches moving,
and recovers definitive verification failures in reverse topological order.

Uncertainty is intentionally stricter than ordinary failure. Any apply exception
after dispatch is `apply_unknown` unless the handler explicitly raises
`OperationNotAppliedError`. Verifier exceptions become `verify_unknown`. Unknown
world state halts new dispatch and requires reconciliation instead of guessed
automatic recovery.
Verification is time-bounded by `verification_policy.timeout_ms` (30 seconds by
default, five-minute hard cap); deadline expiry is verification uncertainty.

Concrete adapters live outside this package. The first adapter is
`@chefgroep/commander-execution-workspace`, which binds `workspace.patch` to the
existing `WorkspaceTransactionEngine`. File policy, owner leases, git
fingerprints, snapshots and atomic writes remain owned by `packages/files`; the
adapter only supplies ExecutionRuntime handlers and postcondition verification.

Verifier evidence follows the same durable-reference allowlist as failure
receipts: `code`, `audit_id`, `snapshot_id`, `pre_image_ref` and
`compensation_receipt`. Arbitrary adapter payloads are omitted from returned
execution snapshots and the execution ledger, including successful verification,
unknown verification and successful rollback verification. Handlers must keep
raw content outside these fields; reference filtering is not secret detection.
