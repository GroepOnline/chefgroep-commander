---
title: RDC-executable Commander control-contract and cutover plan
type: feat
date: 2026-08-31
artifact_contract: ce-unified-plan/v1
artifact_readiness: implementation-ready
execution: rdc
module: commander-control
problem_type: replacement-cutover
tags: [rdc, commanderd, control-contract, cutover, idempotency]
---

# RDC-executable Commander control-contract and cutover plan

## Goal

Use Desktop Commander only as the temporary executor needed to finish ChefGroep Commander, while avoiding RDC's own weak lifecycle semantics. Finish the existing native/release/canary stack first, then implement the missing agent-facing control contract, prove a vendor-off canary, converge the fleet, and only then retire RDC.

## Fixed execution rules

- Always pass explicit RDC `deviceId`; never rely on first-online routing.
- Re-read `git status`, branch, HEAD and remote head before every mutation.
- One active feature/PR lane per worktree. Never repair from the canonical dirty checkout.
- Use short bounded commands; no keep-busy shell loops and no giant multi-purpose bash strings.
- Treat GitHub/CI evidence as SHA-scoped. A head change invalidates old CI/review evidence.
- Prefer targeted tests first, then repository gates. Never infer success from process output alone.
- Never mutate or stop vendor Desktop Commander before the authorized vendor-off canary beat.
- Preserve unrelated changes; existing canonical dirty files are out of scope.
- After each beat record STATE, DELTA, VERIFY, LEARN and exact next beat.

## Beat 0 — exact-state preflight

1. On `joep`, fetch origin and capture `main`, PR #25/#34/#36 heads, worktree cleanliness, running Commander release and health.
2. Use clean exact-head worktrees already present for #25 and #34. Do not use stale PR worktrees.
3. Read exact-head reviews/checks immediately before any merge. Stop on stale approval, red required check, moved head or conflict.
4. Confirm rollback artifact/release currently installed on `joep` before changing release state.

Exit: exact identities are written into the beat handoff; no source/runtime mutation yet.

## Beat 1 — land native artifact PR #25

- Candidate: PR #25, expected head `7b60b9bf4c3cee5746cae0c3675bb35fe1f1259b`.
- Worktree: `worktrees/commander-pr25-reconcile-20260831`.
- Run targeted native-artifact/install checks and `git diff --check` from that exact tree.
- Re-read merge-gate and independent exact-head review.
- Merge only with expected-head protection. Fetch `origin/main` and record resulting main SHA.

Stop: any head movement or missing exact-head authority.

## Beat 2 — release integrity and canary gates

- Retarget/reconcile PR #36 to post-#25 `main`; do not tag yet.
- Verify version sync, release tests, native artifact tests and exact-head CI/review; then land #36.
- Independently re-read PR #34 head `1dd95c6af06789d6f24eab730996dd73a18a2f96`, canary/fleet tests, merge-gate and review; land when latched.
- Fetch final `main`, build one exact immutable native release and verify outer/internal/native digests.

Exit: one post-merge release identity exists: main SHA + version + artifact digest + rollback target.

## Beat 3 — converge `joep` native canary without vendor-off

- Install/activate the exact post-merge immutable release using the repository installer, not ad-hoc Cargo builds.
- Verify `doctor --require-native`, health, release SHA/digest, native process ownership, runtime ledger and a harmless execution probe.
- Reboot/restart first-party Commander only if the repository canary procedure requires it; vendor RDC remains untouched.
- Prove rollback to the recorded prior Commander release and restore the new release.

Exit: first-party Commander survives normal restart and deterministic rollback while RDC remains fallback.

## Beat 4 — open control-contract v2 from fresh main

- Create a new clean worktree only after Beats 1–3: `worktrees/commander-control-contract-v2`.
- Branch from exact fresh `origin/main`: `feat/commander-control-contract-v2`.
- First commit: ADR-0009 defining request identity, argv-native exec, typed job states, leases and retry semantics.
- Open a draft PR early. No fleet migration from this feature PR.

### Slice A — request identity and idempotency

Add `request_id`, `trace_id`, `idempotency_key`, parent linkage and audit correlation. Runtime keeps bounded idempotency results so safe retries return the canonical result instead of double-executing.
Verification: duplicate execution/mutation tests, restart behavior, bounded retention and redaction.

### Slice B — argv-native execution

Make typed `exec` the default: executable + argv + cwd + env overlay + stdin + response wait + hard deadline. Keep raw shell as an explicit capability-gated escape hatch.
Verification: quoting/glob/path regression tests and compat tests for existing callers.

### Slice C — explicit job lifecycle

Add states: queued, spawning, running, waiting_input, idle, detached, exited, failed, cancelled, timed_out, lost, policy_denied. Add timestamps, last input/output, owner, parent task and output cursor.
Expose one `machine.job` lifecycle for get/events/input/cancel/list; search async work also uses normal jobs.

### Slice D — leases and workspace ownership

Add finite session/job leases with renew/reap semantics. Add workspace identity, owner lease and git fingerprint; mutating calls require expected fingerprint and return `WORKSPACE_CHANGED` on stale state.

### Slice E — remote transactional workspace and typed service control

Expose compact workspace read/list/search/patch/snapshot/revert over the existing transactional engine. Add capability-gated service status/start/stop/restart/enable/disable with native user/system service handling.

Each slice: inspect → smallest implementation → targeted tests → full relevant tests → commit → push → exact-head CI/review refresh. Never stack unrelated fixes into the same commit.

## Beat 5 — vendor-off canary

Only after control-contract v2 is merged and a new immutable release is installed on `joep`: run side-by-side parity, prove rollback, then under explicit operational authorization stop vendor RDC temporarily. Exercise run/job/input/cancel/search/workspace/service/screenshot from first-party Commander, capture machine-readable evidence, then restore vendor and verify rollback.

Stop immediately on route loss, release drift, native fallback, orphan process, workspace mismatch not caught fail-closed, or incomplete rollback evidence.

## Beat 6 — staged fleet convergence

Promote the proven release/config/policy tuple to one core server, then the other, then remaining supported hosts. Every host must report desired vs running release, artifact digest, route health, native mode and last-seen. Offline/unsupported hosts are explicit exceptions, never successes.

## Beat 7 — RDC retirement

Remove RDC only when no required operation is RDC-only, first-party routing survives restart, idempotent retries are proven, workspace concurrency fails closed, service control works, fleet is converged and rollback evidence exists. Until then RDC is shadow/fallback only.

## RDC call discipline

Use `start_process` for one bounded operation and read output only when the call reports running. Do not busy-poll. Prefer direct file tools for reads/edits. Use explicit absolute worktree paths. For long CI, query state once per meaningful transition rather than keeping a terminal watcher alive. Never infer host identity from shell prompt; pass `deviceId` on every RDC call.

## Multi-device execution topology

Use the six online RDC devices as a DAG, not as six writers on one task. Four devices are active lanes; two are independent verification lanes.

- Lane A — `joep`: canonical repository mutation, branch/worktree ownership, commits and PR updates.
- Lane B — `jan`: independent build/test reproduction on exact SHAs; no writes to Lane A worktrees.
- Lane C — `chef-control-az-01`: control-plane runtime, install/health/rollback and later canary execution.
- Lane D — `chef-platform-aws-01`: second runtime/fleet node, compatibility and rollout verification.
- Lane V1 — `bc-scan-1`: security/egress/artifact/hash/policy verification.
- Lane V2 — `bc-scan-2`: independent state/release/CI/evidence verification and adversarial checks.

Every lane receives an immutable input identity: repo SHA, artifact digest, device ID and task/beat ID. A verifier must never silently repair the artifact it is verifying.

## Scheduling model: waves, pipelines and barriers

The work is partly parallel and partly ordered. Use three scheduling modes:

1. Fan-out: independent checks/builds start at the same time on separate devices.
2. Pipeline: a downstream lane begins as soon as the exact immutable output it needs exists; it does not wait for unrelated lanes.
3. Barrier: merge, promotion, vendor-off and fleet rollout wait until all required upstream evidence for that gate is green on the same identity.

Example: while Lane A prepares/lands #25, Lane B reproduces its tests, V1 verifies the artifact/security contract and V2 checks exact-head evidence. After the #25 merge barrier, Lane A restacks #36 while C and D can already inspect host readiness. They do not mutate production until the release barrier passes.

## Parallel wave map

### Wave 0 — global preflight

Run all six lanes concurrently: connectivity, clock, disk, repo availability, current Commander/RDC state, runtime health and exact identities. Consolidate before mutation.

### Wave 1 — source/release convergence

A owns #25/#36/#34 branch mutations and GitHub updates. B independently reproduces exact-head tests/builds. V1 checks artifact hashes, egress and capability boundaries. V2 checks PR/CI/review identity. C/D inspect target-host readiness read-only.

Barrier B1: required source heads and evidence are green. Only A performs merge operations.

### Wave 2 — immutable release proof

A builds/publishes the canonical release path. B performs independent reproduction. V1 verifies contents/digests/provenance. V2 verifies release/main/tag identity. C stages on canary; D stages or validates compatibility without becoming production authority.

Barrier B2: one release SHA/digest is accepted by all required lanes.

## Graph-native coordination loop

The six-device fabric coordinates through typed graph objects instead of chat memory or shared shell state. One coordinator owns graph commits; devices only publish immutable observations/results.

Core node types:

- `beat`: one execution cycle and its acceptance target.
- `task`: bounded unit assigned to exactly one writer lane.
- `device`: identity, capabilities, health and current lease.
- `workspace`: repo/root/branch/head/fingerprint ownership.
- `artifact`: commit, tarball, binary, digest or test bundle.
- `evidence`: test, review, health, security or runtime observation.
- `gate`: boolean/typed decision over required evidence.
- `incident`: failure/blocker with retryability and owner.
- `handoff`: immutable output made consumable by another lane.

Core edge types: `depends_on`, `assigned_to`, `produced`, `verified_by`, `supersedes`, `blocks`, `unblocks`, `promotes`, `rolls_back_to`, `observed_on`.

Each object carries `object_id`, `type`, `revision`, `created_at`, `producer_device_id`, `input_refs`, `sha_or_digest`, `status`, `payload_digest` and optional `lease_expires_at`. Objects are append-only; correction creates a new revision with `supersedes` rather than mutating history.

### Device loop

1. `READ`: fetch the current subgraph relevant to the device and its capabilities.
2. `CLAIM`: atomically acquire one ready task/workspace lease.
3. `EXECUTE`: perform only that bounded task against the declared immutable inputs.
4. `EMIT`: publish artifact/evidence/incident objects plus hashes and result state.
5. `VERIFY`: another lane may independently attach `verified_by` evidence.
6. `REDUCE`: coordinator recomputes gates and ready tasks from graph edges.
7. `HANDOFF`: newly unblocked tasks become claimable immediately.
8. Repeat until the beat gate is complete or a stop-condition node blocks the graph.

This makes execution asynchronous between devices but deterministic at barriers: lanes run in parallel whenever their dependency subgraph is ready, then converge only where a gate requires common evidence.

### Graph authority and storage

Do not share one mutable JSON file between devices. Use one append-only authoritative graph ledger on the control plane and give each device a filtered local subgraph/cache. Device writes are proposals/events; only the coordinator commits graph state transitions.

Initial implementation may use SQLite/WAL or a small first-party ledger behind Commander; persistence shape must remain backend-neutral. ClickHouse can receive derived telemetry/events later, but is not the transactional lock/lease authority.

Atomic operations required from the graph authority: `claim_task`, `renew_lease`, `emit_result`, `attach_evidence`, `mark_incident`, `release_workspace`, `recompute_gate`. Every operation is idempotent by request key.

The graph reducer must fail closed on conflicting workspace leases, mismatched input SHA/digest, stale evidence, expired lease, duplicate mutation identity or verifier evidence produced by the same trust domain when independence is required.
