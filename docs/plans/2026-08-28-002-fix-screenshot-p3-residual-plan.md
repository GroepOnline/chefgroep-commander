---
title: Screenshot P3 residual hardening - Plan
type: fix
date: 2026-08-28
artifact_contract: ce-unified-plan/v1
artifact_readiness: implementation-ready
product_contract_source: ce-plan-bootstrap
execution: code
origin: docs/plans/2026-08-28-001-fix-screenshot-p2-hardening-plan.md
---

# Screenshot P3 residual hardening - Plan

## Goal Capsule

- Objective: Close the five residual CHE-202 children (CHE-220 through CHE-224) so `machine.screenshot` remote hops, MCP image bytes, gateway auth, and helper process bounds match the P2 product contract without reopening ADR-0008.
- Authority: `docs/adr/ADR-0008-screen-capture-through-desktop-authority.md` wins over Linear CHE-202 wording. `docs/adr/ADR-0001-protocol-daemon-gateway-mcp-facade.md` wins for Commander protocol vs MCP `2025-06-18`. P2 plan `docs/plans/2026-08-28-001-fix-screenshot-p2-hardening-plan.md` is the prior product contract; do not reverse it.
- Execution profile: New stacked branch/PR after PR #17 tip (include `9c1fc4e` forwarded `decodeScreenshotResult`). Node tests only. No local Rust. No vendor Desktop Commander change.
- Stop conditions: Do not strip `file_ref.path`. Do not fall back to X11 after portal deny/cancel/timeout. Do not require local `screenPolicy` before remote screenshot forward. Do not merge without exact-head CI plus independent APPROVE.
- Tail ownership: Stacked follow-up PR, not more product commits on #17 once this plan executes. Do not commit `.compound-engineering/`, `docs/explainers/`, or CE-only `.gitignore` dirt.

Product Contract preservation: authored in this plan (`ce-plan-bootstrap`) from confirmed scope plus Linear CHE-220–CHE-224. No upstream requirements-only unified plan. R/A/F/AE IDs here are local to this artifact; they do not reuse numbers from the origin P2 plan.

---

## Product Contract

### Summary

P2 already sanitizes errors, caps a single encoded image, and versions `ScreenshotResult`. This slice fixes five leftovers: remote fetch timeout shorter than portal capture, per-image JS length instead of summed UTF-8 payload, unauthenticated remote screenshot trigger, unbounded helper stdio plus SIGTERM-only watchdog, and forwarded metadata that claims an oversize PNG without an image block.

### Problem Frame

A ChatGPT-shaped client hitting a control-plane gateway can still lose a legitimate portal capture to a 15s router abort, overflow a hop with two under-cap images or non-ASCII `data`, fire a remote capture with no bearer, hang RAM on a noisy helper, or pass through a remote success whose `bytes` would encode over 8 MiB with no image to strip.

### Requirements

**Remote hop budget**

- R1. A remote `machine.screenshot` forward must wait at least as long as local portal capture (helper 25s plus parent watchdog slack), not the router default 15s. Covers CHE-220.
- R2. `machine.run` and `machine.task` remote forwards keep the constructor 15s default. Do not map tool `timeout_ms` onto the fetch abort in this slice.

**MCP image payload**

- R3. Typed MCP images are included only when the summed UTF-8 byte length of all `content[]` image `data` strings is at most 8 MiB (`8 * 1024 * 1024`). Covers CHE-221.
- R4. Over-cap omit is still a successful capture: metadata, `file_ref`, and `blob_ref` stay; `image_included` is false; `image_omit_reason` is `encoded_size_cap`. Governs KD1 from origin P2 (keep `file_ref.path`).
- R5. Forwarded success whose `structuredContent.bytes` would encode over 8 MiB is omitted even when `content[]` has no image block. Covers CHE-224.

**Gateway auth vs routing**

- R6. Hop order is: HTTP bearer when a token is configured, then resolve `device_id` / `has(route)`, then gateway-auth adapter on `forward`, then remote-node policy. Local `screenPolicy` is never on this path. Covers CHE-222.
- R7. Remote screenshot must not require this gateway's local `screenPolicy` / `assertScreenCapture`. The remote node remains policy authority for the actual display.
- R8. Unauthenticated `machine.screenshot` when this gateway requires auth must not call inner `forward`. Same `SCREEN_CAPTURE_AUTH_REQUIRED` code as local.
- R8b. Unauthenticated `machine.run` / `machine.task` on the same gateway must not call inner `forward` (`GATEWAY_AUTH_REQUIRED`). Implemented as `adaptRemoteRouterWithGatewayAuth` on the injected router, not a screenshot-only `if` in `tools/call`.

**Helper process**

- R9. Capture helper stdout and stderr buffers are bounded. Excess is dropped, never attached to MCP errors. Covers CHE-223.
- R10. Watchdog timeout SIGTERMs the helper, then SIGKILLs if it is still alive after a short grace. Parent still returns typed `TIMEOUT`.

### Actors

- A1. MCP agent calling `machine.screenshot` on a control-plane or device gateway.
- A2. Device operator who grants or denies XDG Desktop Portal (human-only).
- A3. Gateway operator enabling capture with bearer and device routes.

### Key Flows

- F1. Authenticated remote screenshot that needs a portal click completes without a 15s abort. Trigger: `device_id` on another node, bearer present. Outcome: forwarded success or typed capture error, not `REMOTE_DEVICE_UNAVAILABLE` from abort.
- F2. Unauthenticated screenshot with remote `device_id` when this gateway requires capture auth. Outcome: `SCREEN_CAPTURE_AUTH_REQUIRED`, no inner forward.
- F2b. Unauthenticated `machine.run` with remote `device_id` on that same gateway. Outcome: `GATEWAY_AUTH_REQUIRED`, no inner forward.
- F3. Remote `device_id` on a gateway with no local `screenPolicy`. Outcome: still forwards after bearer (if required).
- F4. Two under-cap images or one UTF-8-heavy `data` string whose JS `.length` is under 8 MiB but UTF-8 bytes are over. Outcome: omit, refs kept.
- F5. Forwarded success with large `bytes` and no image block. Outcome: omit `encoded_size_cap`.
- F6. Helper floods stdout then ignores SIGTERM. Outcome: bounded buffers, SIGKILL, typed `TIMEOUT`, no flood in the RPC body.

### Acceptance Examples

- AE1. Given a remote router whose fetch abort is 15s and a capture that returns at 20s, when an authenticated client calls remote `machine.screenshot`, then the client sees a screenshot result or typed capture error, not a 15s abort. Covers F1 / R1.
- AE2. Given this gateway has `screenRequireAuth` and no configured `bearerToken`, when the client calls `machine.screenshot` with a known remote `device_id`, then the RPC is `SCREEN_CAPTURE_AUTH_REQUIRED` and inner `forward` is not called. Covers F2 / R6 / R8. A bearer-configured gateway still 401s at HTTP before RPC.
- AE2b. Same gateway, `machine.run` with that remote `device_id`: `GATEWAY_AUTH_REQUIRED`, inner `forward` not called.
- AE3. Given no local `screenPolicy` and a valid bearer when auth is required, when `device_id` is remote, then the call is forwarded. Covers F3 / R7.
- AE4. Given two image blocks each under 8 MiB JS length whose summed UTF-8 `data` exceeds 8 MiB, when the cap runs, then there is no image block and `image_omit_reason` is `encoded_size_cap`. Covers F4 / R3 / R4.
- AE5. Given forwarded success with `structuredContent.bytes` that fails `mcpImageFits` and no `content` image, when sanitize runs, then the client result is omitted with `encoded_size_cap` and refs remain. Covers F5 / R5.
- AE6. Given a helper that writes more than the stdio cap and ignores SIGTERM, when the parent watchdog fires, then buffers stay under the cap, the process is SIGKILLed, and the MCP error body does not contain the flood. Covers F6 / R9 / R10.

### Success Criteria

- Node suite green, including `tests/gateway/screenshot.test.mjs`, `tests/gateway/remote-router.test.mjs`, and `tests/screen/capture.test.mjs`.
- Existing P2 tests for encoded cap, sanitize, and `ScreenshotResult` still pass.
- Tool description still states human portal, device-local path, non-fetchable `blob_ref`, and encoded omit.

### Scope Boundaries

In scope: CHE-220, CHE-221, CHE-222, CHE-223, CHE-224 on a stacked PR after #17.

Deferred for later:

- Blob or file retrieve for remote agents.
- `createTaskResult` protocol fields.
- Rust `ScreenshotResult`.
- Thumbnails or downscale when over cap.
- Blocking `machine.run` screenshot binaries after portal deny.
- Disk-budget when `createGateway` omits `screenOutputDir`.
- Bearer-before-forward for `machine.run` and `machine.task`.
- Total JSON-RPC envelope cap (host/model limits stay the ChatGPT canary).

Outside this product:

- Stripping `file_ref.path`.
- X11 after portal deny/cancel/timeout.
- Agent-driven portal consent.
- Vendor Desktop Commander changes.
- New top-level Kater screenshot tool.
- Mixing MCP `2025-06-18` into Commander `schema_version`.
- Requiring local screen policy on the control plane before remote screenshot.

### Key Decisions

- KD1. Keep `file_ref.path` plus `blob_ref`. Inherited from origin P2 KD1. Governs R4.
- KD2. Portal deny/cancel/timeout never falls through to X11. Inherited. Not reopened.
- KD3. Hop order is HTTP bearer (when configured), then route `has(device_id)`, then `adaptRemoteRouterWithGatewayAuth` on `forward`, then remote-node policy. Local screenPolicy is skipped for remote targets. Bearer-before-forward applies to screenshot, run, and task. (session-settled 2026-08-28: user-directed — do not defer run/task.) Governs R6–R8b.

### Sources

- `docs/plans/2026-08-28-001-fix-screenshot-p2-hardening-plan.md`
- `docs/residual-review-findings/joep12-che-202-commander-screen-capture-first-party-waylandx11-screenshot.md`
- Linear CHE-220, CHE-221, CHE-222, CHE-223, CHE-224 (children of CHE-202)
- `packages/gateway/src/server.mjs`, `packages/gateway/src/remote-router.mjs`, `packages/screen/src/index.js`
- PR #17 tip includes `9c1fc4e` (`decodeScreenshotResult` on forwarded success)

---

## Planning Contract

### Key Technical Decisions

- KTD1. Add optional per-call `timeoutMs` on `RemoteDeviceRouter.forward`. It applies only to the forwarded `tools/call` `#post` and its 404-retry `#post`. `#initialize` always uses constructor `timeoutMs` (15_000), including when initialize runs inside a screenshot `forward`. Screenshot `tools/call` post uses at least 40_000 ms (25s helper + 2s slack + ~1s SIGKILL grace + hop/body margin). Constructor default stays 15_000 for run/task. Duck-typed test routers that only implement `forward(deviceId, request)` must keep working. Do not change `DEFAULT_CAPTURE_TIMEOUT_MS`. Governs R1, R2.
- KTD2. Measure MCP image payload with `Buffer.byteLength(data, 'utf8')` summed across `content[]` items of type `image`. Keep `mcpImageFits` for raw PNG `bytes` vs encoded 8 MiB characters. If the summed image payload exceeds `MAX_MCP_IMAGE_DATA_CHARS`, omit all images with `encoded_size_cap`. Base64 is ASCII so this also closes the two-image case. Governs R3.
- KTD3. In `applyScreenshotImageCap`, omit on `claimedOversize` even with no image block, but not when `image_omit_reason` is already `caller_declined`. After `9c1fc4e`, invalid forwarded `structuredContent` is already a typed `-32006`; keep that. Do not strip `file_ref.path`. Governs R5.
- KTD4. Wrap the injected `remoteRouter` with `adaptRemoteRouterWithGatewayAuth`. When `screenRequireAuth && !bearerToken`, `forward` throws before the inner router (`SCREEN_CAPTURE_AUTH_REQUIRED` or `GATEWAY_AUTH_REQUIRED`). `has` stays live. HTTP 401 remains the gate when a token is configured. Do not call `assertScreenCapture` on the control plane for a remote target. Governs R6–R8b / KD3.
- KTD5. Bound helper stdout and stderr independently at a pinned constant of 1 MiB pipe bytes each (`OutputRing`-class size). On overflow, stop retaining chunks and unpipe/destroy that stream. SIGTERM at deadline, then SIGKILL after ~1s if `exitCode` and `signalCode` are still null (do not skip KILL because `child.killed` is true). Typed `TIMEOUT` may reject without awaiting SIGKILL (background reap) so a remote HTTP hop does not pay the grace. Pin the cap in tests. Governs R9, R10.

### Assumptions

- A-INF1. Local checkout may lag origin `9c1fc4e`; implement on a branch rebased onto PR #17 tip.
- A-INF2. Host/model token limits remain a canary. This slice caps summed image `data` UTF-8 bytes, not the whole JSON-RPC envelope.
- A-INF3. Fake-helper and fake-router tests are sufficient. Live portal clicks stay a canary.

### High-Level Technical Design

Screenshot remote hop and image omit: geen mermaid. Interactieve labeled motion-graph (Signaal, insight rail, packet op named hops):

`~/Overleg/chefgroep-commander/2026-08-28-screenshot-p3-hop/canvas.html`

Hops in de graph: requireDeviceAddress → has(device_id) → bearer gate of forward 40s → decode + cap. Lokaal pad: screenPolicy → capture. Omit-pad: include_image / UTF-8 som / claimed bytes → encoded_size_cap of caller_declined. `file_ref.path` blijft.

### Sequencing

U3 (auth hop) before U1 (timeout on the same `forward` call). U2 (summed cap) before U5 (claimed-oversize omit); both edit `applyScreenshotImageCap`. U4 (helper) is independent and may land first or last.

### Sources and research

Load-bearing: `RemoteDeviceRouter.#post` uses a single constructor `timeoutMs` (15s) for initialize and every forward; screenshot portal is 25s + 2s slack. `applyScreenshotImageCap` omits on per-image `data.length` or `claimedOversize && image present` — metadata-only oversize is the CHE-224 hole. Screenshot bearer check sits after the remote-forward branch. `runProcess` concatenates unbounded stdout/stderr and only SIGTERMs. MCP spec still has no `ImageContent.data` max; P2 already capped encoded characters. `docs/solutions/` does not exist.

External research was treated as implementation-guidance for process watchdog and payload UTF-8 sizing. No new library. If a later pass finds a host-documented ChatGPT image byte limit that is tighter than 8 MiB, keep ADR-0008's 8 MiB product cap and record the host as canary.

---

## Implementation Units

### U1. Screenshot-only remote forward timeout

- Goal: Remote portal captures are not aborted at 15s.
- Requirements: R1, R2. Covers AE1 / F1. CHE-220.
- Dependencies: none
- Files: `packages/gateway/src/remote-router.mjs`, `packages/gateway/src/server.mjs`, `tests/gateway/remote-router.test.mjs`, `tests/gateway/screenshot.test.mjs`
- Approach:
  1. Thread optional per-call `timeoutMs` through `forward` into the tools/call `#post` and 404 retry only.
  2. Screenshot sanitizing forward passes >= 40_000. Run/task omit the override. Initialize stays 15_000.
  3. Prove the override without a wall-clock sleep: fake fetch records the abort delay so default forward still uses 15s and screenshot tools/call uses >= 40s.
- Patterns to follow: existing `AbortController` timer in `#post`; screenshot `FORWARD_SANITIZERS` call site.
- Test scenarios:
  - Default `forward` uses constructor 15s abort delay (assert timer value or abort signal, not a 15s sleep).
  - Screenshot override passes >= 40_000 into the tools/call `#post` only.
  - Initialize hop still uses constructor timeout.
- Verification: Remote-router tests that assert constructor 15s vs screenshot >= 40_000 abort delay (or a test clock), plus a gateway assertion that the sanitizing forward passes the screenshot timeout. No 15s+ wall-clock sleep.

### U2. Sum UTF-8 MCP image payload

- Goal: Cap the ChatGPT hop on summed image bytes, not per-block JS length.
- Requirements: R3, R4. Covers AE4 / F4. CHE-221.
- Dependencies: none
- Files: `packages/gateway/src/server.mjs`, `tests/gateway/screenshot.test.mjs`
- Approach:
  1. Replace the per-item `data.length` check with a sum of `Buffer.byteLength(data, 'utf8')` over image items.
  2. Compare the sum to `MAX_MCP_IMAGE_DATA_CHARS`.
  3. Keep `mcpImageFits` for local capture raw `bytes`.
- Patterns to follow: existing `applyScreenshotImageCap` / `omitScreenshotImage`.
- Execution note: Do not write multi-megabyte fixtures into git. Synthesize strings or small non-ASCII payloads whose UTF-8 length exceeds the cap while `.length` does not, plus two modest images whose sum exceeds the cap (tests may temporarily lower the constant via the exported max if needed, or use a test-only helper). Prefer exporting a `mcpImagePayloadFits(content)` helper over mutating the product constant.
- Test scenarios:
  - Two image `data` strings each under the cap, sum over: omit, refs kept. Covers AE4.
  - Single ASCII base64 under cap: image kept (P2 regression).
  - `include_image: false` still `caller_declined`.
- Verification: Gateway screenshot tests. P2 encoded-size fixture still passes.

### U3. Bearer before remote forward (adapter)

- Goal: Unauthenticated clients cannot trigger a remote hop (screenshot, run, or task).
- Requirements: R6, R7, R8, R8b. Covers AE2 / AE2b / AE3 / F2 / F2b / F3. CHE-222. Cites KD3.
- Dependencies: none
- Files: `packages/gateway/src/forward-auth-adapter.mjs`, `packages/gateway/src/server.mjs`, `tests/gateway/forward-auth-adapter.test.mjs`, `tests/gateway/screenshot.test.mjs`, `tests/gateway/remote-router.test.mjs`
- Approach:
  1. Wrap `options.remoteRouter` with `adaptRemoteRouterWithGatewayAuth` when `screenRequireAuth && !bearerToken`.
  2. Inner `forward` is never called. `has` still answers so unknown devices stay `UNKNOWN_DEVICE`.
  3. Screenshot errors stay `SCREEN_CAPTURE_AUTH_REQUIRED`. Run/task use `GATEWAY_AUTH_REQUIRED`.
  4. Keep "no local screenPolicy" forwarding once bearer (if required) is present.
- Patterns to follow: HTTP 401 when a token is configured; duck-typed routers remain wrap-compatible.
- Test scenarios:
  - No configured `bearerToken`, `screenRequireAuth` default true, remote screenshot: `SCREEN_CAPTURE_AUTH_REQUIRED`, inner `forward` not called. Covers AE2. Do not use a missing Authorization header on a tokenized gateway (that is HTTP 401).
  - Same gateway, remote `machine.run`: `GATEWAY_AUTH_REQUIRED`. Covers AE2b.
  - Bearer present, no local `screenPolicy`, remote screenshot: forwarded. Covers AE3.
  - `screenRequireAuth: false` still forwards without bearer.
- Verification: Gateway adapter + screenshot + remote-router tests.

### U4. Bound helper stdio and SIGKILL

- Goal: Watchdog timeout cannot grow unbounded buffers or leave a live helper.
- Requirements: R9, R10. Covers AE6 / F6. CHE-223.
- Dependencies: none
- Files: `packages/screen/src/index.js`, `tests/screen/capture.test.mjs`
- Approach:
  1. Cap retained stdout/stderr bytes; drop the rest.
  2. On watchdog: SIGTERM, then SIGKILL after a short grace if still running.
  3. Keep typed `TIMEOUT`. Do not put stdio on `ScreenCaptureError` (P2 U1).
- Patterns to follow: existing `runProcess` timer; P2 fake-helper tests that plant secrets on stderr.
- Test scenarios:
  - Helper writes past the cap then hangs: retained buffers stay <= cap, parent `TIMEOUT`.
  - Helper ignores SIGTERM: process gone after grace (SIGKILL). Covers AE6.
  - Existing PORTAL_DENIED / TIMEOUT no-X11 table still passes.
- Verification: `npm run test:screen`. Unique flood string absent from any thrown error message/details.

### U5. Omit forwarded oversize metadata

- Goal: Oversize claimed `bytes` omit even without an image block.
- Requirements: R5, R4. Covers AE5 / F5. CHE-224.
- Dependencies: U2
- Files: `packages/gateway/src/server.mjs`, `tests/gateway/screenshot.test.mjs`
- Approach:
  1. In `applyScreenshotImageCap`, omit when `claimedOversize` and the reason is not already `caller_declined`, even with no image block.
  2. Keep `file_ref.path`. Invalid decode still `-32006` per `9c1fc4e`.
- Patterns to follow: P2 forwarded oversize-with-image test; `decodeScreenshotResult` wrapper.
- Test scenarios:
  - Forwarded success, `bytes` over cap, no image block: omit reason set, refs kept. Covers AE5.
  - Forwarded success with oversize `bytes` and `include_image: false`: stays `caller_declined`.
  - Forwarded success under cap, no image because caller declined: still `caller_declined`.
- Verification: Gateway screenshot tests on the decode-then-cap path.

---

## Verification Contract

| Gate | Command | Proves |
| --- | --- | --- |
| Screen | `npm run test:screen` | R9, R10, P2 no-X11 |
| Gateway | `npm run test:gateway` | R1–R8, P2 sanitize/cap/protocol |
| Remote router | `node --test tests/gateway/remote-router.test.mjs` | R1, R2 |
| Full | `npm test` | No suite regression |
| Native | Do not run `cargo` on laptop `joep` | Out of this slice |

Behavioral evaluation: live portal and ChatGPT account remain canary.

---

## Definition of Done

Global: Five units landed on a stacked PR based on PR #17 tip. `npm test` green. KD3 hop order documented in tests. No `file_ref.path` strip. No X11 fallback. Bearer-before-forward is an adapter on the remote router for screenshot, run, and task. No CE/explainer dump in the product commit.

Per unit: U1 AE1, U2 AE4, U3 AE2 and AE3, U4 AE6, U5 AE5.

---

## System-Wide Impact

Control-plane gateways that advertise `machine.screenshot` will reject unauthenticated remote screenshot even when the downstream node would have accepted a device-side bearer. Operators must keep gateway bearer enabled where capture is enabled (already P2). Remote screenshot fetch budget moves from 15s toward ~40s. MCP agents still lose pixels when summed image UTF-8 exceeds 8 MiB; omit stays in-band. Helper SIGKILL can interrupt a stuck portal helper; that is the point of the watchdog.

Agent-native: this is the existing `machine.screenshot` tool. Do not add a Kater tool. Portal consent stays human-only. Tool text may mention that remote hops use a longer fetch budget than run.

---

## Risks

- Per-call timeout that accidentally applies to `initialize` would stall session setup. Mitigation: override only the screenshot tool forward, not constructor default.
- Summing UTF-8 of image `data` while still comparing to a "character" constant can confuse readers. Mitigation: keep `MAX_MCP_IMAGE_DATA_CHARS` as the wire budget; document that the sum is UTF-8 bytes of `data` (equal to `.length` for base64).
- SIGKILL during a slow but healthy helper after a too-short grace. Mitigation: grace only after the existing 25s helper timeout, not instead of it.
- Requiring local screen policy before forward would break control-plane routing. Mitigation: KD3 / R7.

---

## Open Questions

None blocking. Bearer-before-forward on run/task is in this slice via `adaptRemoteRouterWithGatewayAuth`.
