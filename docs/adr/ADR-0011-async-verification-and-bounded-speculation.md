# ADR-0011: Async verification and bounded speculative execution

Status: accepted
Date: 2026-09-06

## Context

Commander already has optimistic file concurrency, pre-image snapshots, atomic
writes, durable job supervision and bounded task execution. In the current
compatibility phase ChatGPT can reach Commander through RDC-backed tooling, but
the transport path must not become the owner of execution semantics.

Blocking every next mutation until the previous one is fully verified wastes
the rollback guarantees already present in Commander. Conversely, unbounded
fire-and-forget execution would turn delayed verification into unsafe drift.

The runtime therefore needs an explicit distinction between an operation being
applied to the world and that postcondition being independently verified.

## Decision

Commander owns a transport-independent execution coordinator with a bounded
speculative window. Default `max_speculative_depth` is 5; callers may choose a
smaller policy value but may not bypass the upper bound.

The operation lifecycle distinguishes:

`admitted -> dispatched -> applied -> verifying -> verified`

Verification failure is not equivalent to dispatch failure. A failed ancestor
marks dependent operations `tainted`; recovery is dependency-aware and uses
rollback or compensation rather than pretending downstream work stayed valid.

Operations declare one side-effect class: `reversible`, `compensatable`, or
`irreversible`. Reversible operations require durable pre-image evidence before
`applied`. Compensatable operations require a declared compensation action.
Irreversible operations form verified-dependency barriers and are never
speculative by default.
The execution ledger persists operation state and durable evidence references,
not raw pre-image bytes or arbitrary tool input. File content stays in the
existing snapshot store; execution records refer to it by `snapshot_id` or
`pre_image_ref`.

RDC, MCP, CLI, Codex and future clients are adapters over the same semantics.
The direct ChatGPT Commander path must reuse this coordinator rather than
reimplementing approval, rollback or dependency policy in the MCP layer.

## Consequences

- Verification may lag execution by a bounded number of operations.
- `applied` can unblock a speculative dependent while `verified` remains false.
- A verification failure can invalidate already-applied descendants, which are
  explicitly marked `tainted` and recovered in dependency order.
- Rollback completion is not trusted until rollback verification succeeds.
- Irreversible external effects remain conservative barriers.
- Transport replacement does not change execution correctness.

## First implementation slice

`packages/execution` introduces the domain model, atomic execution ledger,
bounded speculative coordinator, taint propagation and rollback receipts. It
intentionally does not yet expose a new direct ChatGPT/MCP mutation surface.
Persisted execution records are evidence only in this slice; restart reconciliation
and crash-resume authority require a separate observed-state recovery contract.

## Scheduler follow-up

`ExecutionRuntime` executes the coordinator contract with injected apply,
verify, rollback and rollback-verifier handlers. A dependent may dispatch as
soon as its `applied` dependency and speculative policy permit, while the prior
verification remains in flight.

Definitive verification failure taints causal descendants and recovers applied
work in reverse topological order. A descendant already executing when it is
tainted may still persist its apply receipt, but remains tainted and is then
recovered. Causally independent branches continue unless the execution enters
an unknown-world state.

Unknown is fail-closed: post-dispatch apply exceptions are `apply_unknown` unless
there is explicit evidence that no side effect occurred; verifier exceptions are
`verify_unknown`. These states halt new dispatch and require observed-world
reconciliation rather than speculative rollback.
Verification has a finite per-operation deadline (30 seconds by default, hard-capped
at five minutes); expiry is `verify_unknown`, never implicit success or false failure.
