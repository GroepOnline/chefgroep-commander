# Design rationale and trade-offs

This page records concise engineering rationale, alternatives and consequences. It is not a transcript of private reasoning; durable decisions belong in reviewable ADRs.

## Distributed execution system, not “an MCP server with helpers”

**Decision.** Keep canonical semantics below MCP and expose MCP as one facade.

**Why.** Transport-specific APIs create duplicated security, lifecycle and result semantics. A versioned contract allows ChatGPT, local tools and future clients to share one execution model.

**Rejected alternative.** Add more MCP tools directly to the donor server. This is fast initially but cements donor strings and transport behavior as architecture.

**Cost.** More explicit protocol/versioning work and adapters.

## Stateless gateway, device-local runtime state

**Decision.** The gateway authenticates, authorizes and routes; `commanderd` owns sessions, jobs and host effects.

**Why.** Shell state is naturally machine-local. Centralizing it creates split-brain/reconnect complexity and turns the gateway into a fragile process host.

**Rejected alternative.** Run all jobs in the gateway. This weakens device affinity and horizontal scaling.

**Cost.** Device recovery and reconciliation semantics must be explicit. “Durable” cannot be claimed for live processes that disappear on daemon restart.

## Explicit addressing before generalized scheduling

**Decision.** Durable execution names `device_id`; only explicit placement-capable requests may choose a class/pool.

**Why.** Silent rerouting can mutate the wrong machine. Availability must not override intent.

**Rejected alternative.** Pick any healthy host when a route fails.

**Cost.** Callers must know when they want a specific device versus disposable capacity.

## Capabilities instead of command regexes

**Decision.** Authorize identity, paths, process class, network and secret use. Keep command deny lists only as UX guards.

**Why.** Equivalent shell effects can be encoded many ways. String matching cannot contain arbitrary code execution.

**Rejected alternative.** Expand `blockedCommands` indefinitely.

**Cost.** OS isolation and granular capability policy require more platform work.

## Structured bounded results

**Decision.** Return status, identifiers, cursors, digests, changed-file metadata and evidence references.

**Why.** Terminal text is ambiguous and unbounded output consumes model context. Stable identifiers support retries, reconciliation and audit joins.

**Rejected alternative.** Return one text blob and let each client parse it.

**Cost.** Protocol evolution and compatibility mapping.

## Transactional mutation with pre-images

**Decision.** Validate expected content, capture a pre-image, write atomically and produce evidence.

**Why.** Silent last-writer-wins and partial writes are unacceptable for autonomous editing.

**Rejected alternative.** Direct overwrite plus best-effort backup.

**Cost.** Storage, fsync and cleanup complexity.

## Applied and verified are separate

**Decision.** Reversible/compensatable work may proceed within a bounded speculative DAG; irreversible effects require stronger barriers.

**Why.** Fully serial verification is safe but slow. Unbounded speculation is fast but makes rollback unsafe.

**Rejected alternatives.** Treat process exit as proof; or allow unlimited optimistic descendants.

**Cost.** Taint propagation, compensation receipts and rollback verification become first-class state.

## Provider-neutral target fabric

**Decision.** Providers implement a normalized contract; Daytona remains optional.

**Why.** Provider credentials, lifecycle and failure behavior must not leak into every caller. This preserves self-hosted and future hosted distributions.

**Rejected alternative.** Expose Daytona directly as product semantics.

**Cost.** The abstraction must not collapse into a lowest-common-denominator API.

## Standalone core with extension seams

**Decision.** ChefFactory, Brain, ChefShare, Kater and Herdr may integrate but cannot become boot/runtime prerequisites.

**Why.** Dogfooding should use the same core as external/self-hosted deployments. Hidden internal coupling creates an unshippable fork.

**Rejected alternative.** Put organization policy and orchestration directly in core packages.

**Cost.** Explicit interfaces, injected policy and extension packaging.

## Evidence hierarchy

**Decision.** Bind claims to exact source SHA, workflow identity, immutable artifact digest, activated release and fresh runtime evidence.

**Why.** “Merged”, “green”, “released”, “deployed” and “healthy” answer different questions.

**Rejected alternative.** Use the latest successful run or prose status as proof.

**Cost.** More evidence collection and freshness handling, but far fewer false readiness claims.
