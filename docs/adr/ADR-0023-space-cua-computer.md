# ADR-0023: Opt-in SPACE sandboxes with independent Cua computer-use extension

Status: Experimental, source-only implementation; production admission blocked on live acceptance.
Date: 2026-10-16
Upstream: https://github.com/perplexityai/SPACE and https://github.com/trycua/cua

## Decision

Commander owns identity, authority, target routing, accounting and evidence. SPACE is an optional provider behind TargetFabric. Cua Driver is a separate, optional computer-use transport adapter; Cua Spaces can eventually provide an authenticated cua-spacesd endpoint using the same tool boundary. Neither project replaces Commander's gateway nor grants a prompt authority.

SPACE uses Apache-2.0; Cua Driver is MIT. The Cua Spaces application is FSL-1.1-MIT source-available: do not vendor/repackage it into Commander without a separate license review. Cua Perception bundles AGPL-3.0 model components and is expressly excluded. The deprecated cua-computer and cuabot packages are not dependencies.

## Implemented source seam

- `COMMANDER_SPACE_TARGETS=1` is necessary, otherwise SPACE is absent from target.prepare discovery.
- `SPACE_API_URL`, `SPACE_API_TOKEN`, `SPACE_TEMPLATE` are service-owned. A remote API hostname needs explicit `COMMANDER_SPACE_APPROVED_API_HOSTS`, uses HTTPS, rejects redirects, and never accepts a credential in the request.
- `SPACE_TEMPLATE` must be an explicitly pinned version or `@sha256:` digest; bare template names and mutable tags (`latest`, `main`, `stable`, etc.) are rejected. The HTTP adapter uses the documented `/v1` API and deterministic idempotency keys per `(owner, operation, target, request_id)` for all mutations.
- The lifecycle-only provider admits disposable `agent-minimal`, `agent-code`, `ci`, `infra`, and `full`. It rejects browser, bootstrap, git materialization, and secret references until end-to-end proof.
- SPACE creates/pauses/suspends/wakes/deletes, waits for asynchronous operations, and verifies the post-mutation resource state before claiming `verified:true`. It defines explicit error classes (`SpaceAmbiguousResultError`, `SpaceOperationTimeoutError`, `SpaceRecoveryRequiredError`) for ambiguous outcomes, timeouts, and postcondition failures. Snapshot and fork are intentionally not claimed.
- SPACE separates `lifecycle_capabilities` (`lifecycle.pause`, `lifecycle.resume`) from `execution_capabilities` (`[]`) and marks `lifecycle_ready:true`, `ttl_enforced:false`, and `execution_ready:false`. Do NOT make it production default or claim readiness based on a successful prepare alone.
- `CuaComputerExtension` requires an operator-owned MCP client and an explicit authorizer receiving target, window, snapshot, and action context. It enforces window-bound, non-expired snapshot tokens before input actions, prevents duplicate action replay without re-observation, validates driver results, and bounds call timeout, response size, and concurrency. No daemon auto-start, script execution, profile grants or implicit foreground input.

## Cua Spaces

`cua-spacesd` offers authenticated gRPC and Streamable HTTP MCP on port 3211; HTTP `/health` alone does not prove desktop/action readiness. Keep tokens in a service-side broker and use explicit authorization for screenshot and input. Its multiplayer and Teleport functionality may transfer signed-in sessions, so it must be separately opt-in and must not silently replicate an existing user's browser profile.

## Acceptance gates

1. Pin SPACE server image and guest template to immutable digests; verify host KVM and x86_64 or documented compatible runtime.
2. On a disposable environment, prove create, readiness, idempotent retry, command-attach output/exit, pause/suspend/wake, delete and crash recovery. The command stream has a session-scoped data-plane token, distinct from the management bearer.
3. Implement resource budgets, expiry reconciler, idempotent lifecycle recovery and exact-result provenance before treating it as a standard box.
4. Add a reviewed, pinned Cua Driver MCP client transport on a sandbox or enrolled desktop; verify target-bound screenshots, action results, explicit user grants, Wayland failures and cleanup.
5. Validate Cua Spaces FSL licensing, host/session permissions, capability probes, actual remote encrypted transport, and human takeover before enabling it.
6. Preserve current Commander fleet routing and Daytona fallback; no automatic reroute of explicit device_id or production workload.

## Local checks

`npm run test:targets` includes the SPACE lifecycle and CUA policy tests. These are mocked API/MCP contract checks, not live host or desktop acceptance.

## PR #206 execution integration (opt-in, not production admitted)

- SPACE command attach uses a separately injected `SpaceCommandExecutor` with an explicit Commander policy authorizer. It verifies ownership, expiry, running target, deterministic request idempotency and a session-scoped data-plane SSE bearer. Stream acceptance requires an `attached` frame and a successful `process_exited`; output size, time, redirect, origin mismatch and replay gaps fail closed. The executor is **not automatically exposed by target.prepare**.
- SPACE prepare verifies live owner/request/managed/expiry metadata and derives expiry evidence from that persisted record so idempotent retries cannot report a later, unpersisted expiry. The expiry reconciler treats metadata only as a candidate filter and requires an injected, independent ownership verifier before deletion; without one, including in the one-shot `npm run space:reconcile` entrypoint, it fails closed. `ttl_enforced:false` stays unchanged until a durable ownership source and external recurring, crash-recoverable worker pass live acceptance.
- Cua Driver requires an explicit trusted `verifySession` callback in addition to Commander action authorization. Each operation must be granted for the exact target, current GUI session, PID/window (or display), capability and expiry; expiry is rechecked after asynchronous policy authorization and immediately before transport. Session rotation blocks input until new observation. No default consent, background GUI takeover or daemon spawn is enabled.
- Remaining admission: verify approved SPACE host with KVM, immutable server and guest/runtime digests, commanderd artifact bootstrap, and end-to-end sandbox execution plus deterministic cleanup with a recurrent supervisor; independently verify a GUI-session attestor with explicit consent on the enrolled desktop. Without these, retain draft, opt-in and `execution_ready:false`.

## Verification

- Mock contract regression: `npm run test:targets`. After every branch update, verify full CI and graph generation on the exact new SHA.
- Real acceptance must prove run/attach/exit with a disposable SPACE and approved GUI session; mocked API/MCP calls are not evidence of this.

- The opt-in executor can be reached through `TargetFabric.executeCommand` only when the SPACE provider was constructed with an explicitly injected executor. Otherwise it fails closed. Before command creation the live SPACE management record must confirm the exact sandbox ID, `commander_managed` marker, owner, identical expiry and running state; locally supplied target labels are not authorization.
