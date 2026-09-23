---
title: Screenshot P2 hardening - Plan
type: fix
date: 2026-08-28
deepened: 2026-08-28
artifact_contract: ce-unified-plan/v1
artifact_readiness: implementation-ready
product_contract_source: ce-plan-bootstrap
execution: code
---

# Screenshot P2 hardening - Plan

## Goal Capsule

- Objective: Close remaining CHE-202 P2 gaps on PR #17 so `machine.screenshot` is a bounded, versioned, consent-honest MCP result without reopening ADR-0008.
- Authority: `docs/adr/ADR-0008-screen-capture-through-desktop-authority.md` wins over Linear CHE-202 wording and over the untracked explainer. `docs/adr/ADR-0001-protocol-daemon-gateway-mcp-facade.md` wins for Commander `protocol` / `schema_version` vs MCP `2025-06-18`.
- Execution profile: Land on existing branch `joep12/che-202-commander-screen-capture-first-party-waylandx11-screenshot` / PR #17. Node tests only. No local Rust. No vendor Desktop Commander change.
- Stop conditions: Do not strip `file_ref.path`. Do not fall back to X11 after portal deny/cancel/timeout. Do not reverse listen-then-reconcile. Do not revert the screenshot dir to `os.tmpdir()`. Do not merge without exact-head CI plus independent APPROVE.
- Tail ownership: Existing PR #17. Do not open a sibling PR. Do not commit `.compound-engineering/`, `docs/explainers/`, or CE-only `.gitignore` dirt.

## Product Contract

### Summary

`machine.screenshot` already captures a managed PNG under desktop authority. This slice hardens what an MCP agent sees: no helper stdio in errors, an 8 MiB cap on the encoded image that actually travels on the wire, Commander protocol identity on the result, and tests for the two unproven consent/TTL claims.

### Problem Frame

ChatGPT and other MCP callers consume `content[]` plus `structuredContent`. Today a just-under-8-MiB PNG can encode to more than 8 MiB of `ImageContent.data`, helper stderr can appear in JSON-RPC `error.data.details` and `error.message`, and screenshot success is an unversioned object unlike `RunResult`. Portal `TIMEOUT` / `PORTAL_DENIED` and the live per-file unlink timer are implemented but not proven.

### Requirements

**Errors and dumps**

- R1. Screenshot JSON-RPC errors must not include helper `stdout`, `stderr`, helper JSON `message`/`uri`/`outputPath`, or Node `fs` paths in `error.message` or `error.data.details`.
- R2. Typed `error.data.code` remains the branch key (`TIMEOUT`, `PORTAL_DENIED`, `CANCELLED`, `HELPER_NOT_FOUND`, and existing codes).
- R10. Unexpected failures during budget measure, capture, TOCTOU, or embed map to JSON-RPC `-32006` with a typed code and a short gateway message, not `-32603` with `err.message`.

**Wire image**

- R3. A typed MCP image is included only when the base64 `data` string is at most 8 MiB (`8 * 1024 * 1024` characters).
- R4. Over-cap or `include_image: false` is still a successful capture: metadata, `file_ref`, and `blob_ref` stay; `image_included` is false; `image_omit_reason` is set.

**Protocol identity**

- R5. Screenshot `structuredContent` and its JSON text twin carry `protocol: chefgroep.commander.protocol.v1` and `schema_version: 1`.
- R6. MCP `initialize.protocolVersion` and `MCP-Protocol-Version` stay `2025-06-18`.

**Consent and retention**

- R7. Wayland and unknown (empty or non-`x11`) `auto` never invoke X11 after helper codes `TIMEOUT` or `PORTAL_DENIED` (same as existing `CANCELLED`).
- R8. The per-file gateway timer unlinks the managed PNG when remaining TTL elapses, including after listen re-arm.

**Local refs (settled product)**

- R9. Keep device-local `file_ref.path` plus SHA-256 `blob_ref`. Cloud callers use the optional image or metadata only. Governs KD1.

### Actors

- A1. MCP agent (ChatGPT / Kater / Cursor) calling `machine.screenshot`.
- A2. Device operator who grants or denies XDG Desktop Portal.
- A3. Gateway operator enabling capture with bearer and XDG state dir.

### Key Flows

- F1. Happy capture with image under encoded cap. Trigger: `tools/call` with `device_id`. Outcome: `image_included: true`, protocol fields present, no omit reason.
- F2. Capture succeeds, image omitted. Trigger: `include_image: false` or encoded size over 8 MiB. Outcome: success, `image_omit_reason` set, refs present, no `content` image block.
- F3. Portal deny/timeout. Trigger: helper JSON `PORTAL_DENIED` or `TIMEOUT` under Wayland `auto`. Outcome: JSON-RPC `-32006` with typed code, no X11, no helper stdio in the error.
- F4. Retention fire. Trigger: re-armed remaining TTL elapses. Outcome: managed file `ENOENT` without waiting the 60s product minimum.

### Acceptance Examples

- AE1. Given a fake helper that plants a unique secret on stderr, in invalid stdout, or in JSON `message`/`uri`/`outputPath`, when the MCP client calls `machine.screenshot`, then the full RPC body does not contain that secret. Covers F3 / R1.
- AE2. Given a PNG whose raw size is under 8 MiB and whose base64 length is over 8 MiB, when `include_image` is true, then the result has no image content block, `image_included` is false, `image_omit_reason` is `encoded_size_cap`, and `file_ref.path` remains. Covers F2 / R3 / R4 / R9.
- AE3. Given a successful capture under the encoded cap, when the client reads `structuredContent`, then `protocol` is `chefgroep.commander.protocol.v1` and `schema_version` is 1. Covers F1 / R5.
- AE4. Given Wayland `auto` and a helper that returns `TIMEOUT` or `PORTAL_DENIED`, when capture runs with an X11 marker binary, then the marker file is absent and the error code matches. Covers F3 / R7.
- AE5. Given a live managed PNG whose remaining TTL is ~100–400 ms, when the gateway listens and the test awaits that tick, then the file is gone before `close()`. Covers F4 / R8.
- AE6. Given `screenCapture` returns metadata for a missing path with `include_image: true`, when the MCP client calls `machine.screenshot`, then the RPC is `-32006` not `-32603` and the absolute path is absent. Covers R10.

### Success Criteria

- Node suite green (`npm test`), including `tests/screen/capture.test.mjs`, `tests/gateway/screenshot.test.mjs`, and `npm run test:protocol` for U3 `ScreenshotResult`.
- ADR-0008 and `docs/ARCHITECTURE.md` say encoded/response cap, not raw PNG.
- Tool description states human portal, device-local path, non-fetchable `blob_ref`, and encoded omit.

### Scope Boundaries

In scope: error sanitization, encoded 8 MiB embed gate, `ScreenshotResult` protocol fields, portal TIMEOUT/PORTAL_DENIED tests, timer-fire test, tool/ADR/protocol wording on this PR.

Deferred for later:

- Blob or file retrieve for remote agents.
- `createTaskResult` protocol fields.
- Rust `ScreenshotResult`.
- Thumbnails or downscale when over cap.
- Blocking `machine.run` screenshot binaries after portal deny.
- Disk-budget when `createGateway` omits `screenOutputDir` (CLI always sets it).

Outside this product:

- Stripping `file_ref.path`.
- X11 after portal deny/cancel/timeout.
- Agent-driven portal consent.
- Vendor Desktop Commander changes.
- New top-level Kater screenshot tool.
- Mixing MCP `2025-06-18` into Commander `schema_version`.

### Key Decisions

- KD1. Keep `file_ref.path` plus `blob_ref`. (session-settled: user-approved — chosen over stripping the path from MCP: ADR-0008 requires a local file_ref and a sha256 blob_ref; remote callers consume image plus blob identity.) Governs R9.
- KD2. Portal deny/cancel/timeout never falls through to X11. (session-settled: user-directed — chosen over X11 fallback after portal fail: desktop consent is the security boundary.) Governs R7.
- KD3. Trusted-only `screen.capture` and bearer when capture is enabled. (session-settled: user-directed — chosen over sandboxed capture: desktop authority is not a sandboxed tool.) Governs existing gateway policy; not reopened here.

### Sources

- `docs/adr/ADR-0008-screen-capture-through-desktop-authority.md`
- `docs/adr/ADR-0001-protocol-daemon-gateway-mcp-facade.md`
- `docs/SECURITY.md`, `docs/ARCHITECTURE.md`, `docs/protocol/v1.md`
- `packages/gateway/src/server.mjs`, `packages/screen/src/index.js`, `packages/protocol/src/envelope.js`
- MCP has no spec max for `ImageContent.data`; hosts impose practical limits. Cap the encoded image, keep metadata when omitting. https://github.com/modelcontextprotocol/python-sdk/issues/2557

Product Contract preservation: authored in this plan (`ce-plan-bootstrap`). No upstream requirements-only unified plan.

## Planning Contract

### Key Technical Decisions

- KTD1. Cap the MCP image `data` string at 8 MiB characters, not raw PNG bytes. ADR-0008 already says an 8 MiB response cap. Current `shot.bytes <= 8 MiB` then `toString('base64')` can put ~10.7 MiB on the wire. Do not cap the entire JSON-RPC envelope in this slice. Host/model limits remain the ChatGPT canary, not this slice's gate. Do not add ResourceLink/blob-fetch (rejected vs R9 / KD1). After `remoteRouter.forward` of a screenshot success, apply the same encoded omit so an unpatched node cannot put oversize `ImageContent.data` on the ChatGPT hop. Keep `file_ref.path` on forwarded success.
- KTD2. When `include_image` is false, set `image_omit_reason` to `caller_declined` without measuring encoded size. Use `encoded_size_cap` only when the caller wants an image and encoded length exceeds 8 MiB. Omit the field when `image_included` is true. Integrity failure stays an error plus unlink, not an omit.
- KTD3. Gateway-owned screenshot error envelope on every ChatGPT-facing hop, local and forwarded. Message is a short string keyed by `error.data.code`. Details allowlist is `{ backend }` or `{ command, errno }` for `HELPER_NOT_FOUND`. Never attach pipes, helper JSON `parsed`, or Node `fs` `err.message`. After `remoteRouter.forward`, replace any screenshot JSON-RPC error (including `-32603`) with that envelope. Catch every non-`PolicyDeniedError` inside the screenshot `serializeCapture` callback so budget measure, capture, TOCTOU, embed, and later `createScreenshotResult` throws become `-32006`, not HTTP `-32603`.
- KTD4. Add `ScreenshotResult` with `additionalProperties: false`. Required: `protocol`, `schema_version`, `device_id`, `mime_type`, `bytes`, `sha256`, `backend`, `captured_at`, `expires_at`, `file_ref`, `blob_ref`, `image_included`. Optional: `image_omit_reason` enum `encoded_size_cap` | `caller_declined`. Add `$defs.FileRef` with `kind` const `local-path`, `path`, `expires_at`. `createScreenshotResult` / `decodeScreenshotResult` validate `device_id` with `assertSegment` only. Do not call `makeAddress`. Do not add `session_id` / `job_id`. Do not stamp MCP `2025-06-18` on the screenshot body. Governs R5 / R6.
- KTD5. Prove timer unlink only via listen re-arm: backdated mtime such that `remainingMs` is ~100–400 ms, `listen()`, await past that tick, assert `ENOENT`, then `close()`. Do not add a `delayMs` test hook on `armScreenshotExpiry`. Do not lower the 60s product minimum. Do not test only `rescheduleScreenshotRetention`.
- KTD6. Listen binds HTTP first, then best-effort retention reconcile. (session-settled: user-approved — chosen over reconcile-before-bind try/catch: health/run/task must stay up; capture still fail-closes `INSECURE_OUTPUT_DIR`.) Already on the branch. Do not reverse it.
- KTD7. Default screenshot dir is XDG state, not `os.tmpdir()`. (session-settled: user-approved — chosen over world-sticky tmp: PNG privacy.) Already on the branch. Do not reverse it.

### Assumptions

- A-INF1. ChatGPT-shaped clients that only read `content[]` must see the same `image_included` / omit reason as `structuredContent` (keep the JSON text twin in lockstep).
- A-INF2. Measuring encoded `ImageContent.data` length honors ADR-0008 in this slice. Host/model limits are unknown and stay the ChatGPT canary. A total-envelope cap is deferred.
- A-INF3. Fake-helper tests (existing `CANCELLED` fixture) are sufficient for TIMEOUT/PORTAL_DENIED. Live portal clicks stay a canary, not CI.

### High-Level Technical Design

```mermaid
flowchart TD
  capture[captureScreen PNG] --> meta[metadata file_ref blob_ref]
  meta --> want{include_image and encoded data length <= 8 MiB?}
  want -->|yes| embed[MCP image block image_included true]
  want -->|no| omit[no image block image_omit_reason set]
  embed --> out[structuredContent plus content text]
  omit --> out
```

Screenshot failures stay JSON-RPC `-32006` with `data.code`. They are not `machine.run`-style `isError` results.

### Sequencing

U1 (sanitize) has no dependency. U2 (cap) and U3 (protocol) can proceed after or beside U1. U4 and U5 are tests that may land with the units they prove, or immediately after. Prefer U1 then U2 then U3 then remaining tests if a single implementer serializes.

### Sources and research

Load-bearing: MCP spec does not cap `ImageContent.data`; base64 is the wire form (~4/3). Local `RunResult` already uses `protocol` + `schema_version`. Policy errors already omit raw dumps. `docs/solutions/` does not exist.

## Implementation Units

### U1. Sanitize screenshot error envelopes

- Goal: Helper stdio, helper JSON, and Node path strings never reach MCP JSON-RPC errors.
- Requirements: R1, R2, R10. Covers AE1 / AE6 / F3.
- Dependencies: none
- Files: `packages/screen/src/index.js`, `packages/gateway/src/server.mjs`, `tests/screen/capture.test.mjs`, `tests/gateway/screenshot.test.mjs`
- Approach:
  1. Change `capturePortal` / `captureX11` so failed `runProcess` results and helper `parsed` blobs are not stored as `details`.
  2. Use short typed gateway messages instead of `result.stderr` or helper `message`.
  3. Catch every non-`PolicyDeniedError` inside the screenshot `serializeCapture` callback (budget measure, capture, TOCTOU, embed, protocol factory) and return `-32006` with a short gateway message.
  4. After `remoteRouter.forward`, replace any screenshot JSON-RPC error with that same envelope. Add a test that forwards `-32006` and `-32603` whose message/details contain a unique secret.
- Patterns to follow: `PolicyDeniedError` path (`data: { code: 'POLICY_DENIED' }` only).
- Test scenarios:
  - Fake helper writes a unique secret to stderr and exits non-zero. Full `JSON.stringify` of the RPC body does not contain the secret.
  - Invalid helper stdout containing a unique secret (`INVALID_HELPER_RESULT`) is absent from message and details.
  - Valid JSON `{ ok:false, code:"PORTAL_DENIED", message:SECRET, uri:"file:///...", outputPath:"/home/..." }` yields typed `PORTAL_DENIED` with secret/uri/path absent.
  - `measureManagedScreenshots` rejects with a Node error whose message contains a unique path: `-32006`, path absent. Covers AE6.
  - Forwarded `-32006` and `-32603` whose message/details contain a unique secret: client-facing RPC body does not contain the secret.
  - `HELPER_NOT_FOUND` may include `command`, not env or stderr.
- Verification: Targeted `node --test` on the two test files, then the secret string does not appear in the RPC body.

### U2. Cap encoded MCP image and advertise omit reason

- Goal: Cap `ImageContent.data` at 8 MiB characters to match ADR-0008. Host/model limits stay the ChatGPT canary.
- Requirements: R3, R4, R9. Covers AE2 / F2.
- Dependencies: none
- Files: `packages/gateway/src/server.mjs`, `tests/gateway/screenshot.test.mjs`, `docs/adr/ADR-0008-screen-capture-through-desktop-authority.md`, `docs/ARCHITECTURE.md`, gateway tool description in `packages/gateway/src/server.mjs`
- Approach:
  1. Compute encoded length (`bytes.toString('base64').length` or `4 * ceil(n/3)`) before attaching an image block.
  2. Align the TOCTOU re-stat check with the same encoded rule.
  3. Set `image_omit_reason` per KTD2. Keep `file_ref.path`.
  4. After `remoteRouter.forward` of screenshot success, apply the same encoded omit. Test a forwarded payload whose base64 is over 8 MiB: no image block, `encoded_size_cap`, refs kept.
  5. Update ADR/ARCHITECTURE and the tool description: human portal, device-local path, non-fetchable blob_ref, encoded omit.
- Patterns to follow: existing `include_image: false` success path; `MAX_CAPTURE_FILE_BYTES` in the screen package stays 64 MiB on disk.
- Test scenarios:
  - Fixture whose raw size is under 8 MiB and encoded size is over 8 MiB: no `content` image, `image_included` false, `image_omit_reason` `encoded_size_cap`, refs present. Covers AE2.
  - Encoded size under cap: image block present, no omit reason.
  - `include_image: false`: `caller_declined`, no image block, capture still succeeds.
  - `content[0]` JSON text matches `structuredContent` for `image_included` and omit reason.
- Execution note: Do not write a 6–8 MiB fixture into git. Synthesize a buffer in the test or export a `mcpImageFits(byteLength)` helper.
- Verification: Gateway screenshot tests prove omit vs embed without a huge checked-in PNG.

### U3. Version ScreenshotResult in Commander protocol

- Goal: Screenshot success is a first-party protocol object, not ad-hoc JSON.
- Requirements: R5, R6. Covers AE3 / F1.
- Dependencies: none
- Files: `packages/protocol/src/envelope.js`, `packages/protocol/src/index.js`, `packages/protocol/schema/v1.json`, `docs/protocol/v1.md`, `packages/gateway/src/server.mjs`, `tests/protocol/envelope.test.mjs`, `tests/protocol/schema.test.mjs`, `tests/gateway/screenshot.test.mjs`
- Approach:
  1. Add `createScreenshotResult` / `decodeScreenshotResult` using `PROTOCOL_ID` and `SCHEMA_VERSION`.
  2. Add `$defs.ScreenshotResult` and `$defs.FileRef` per KTD4 (`additionalProperties: false`).
  3. Gateway emits the factory output for both structured content and the JSON text twin.
- Patterns to follow: `PROTOCOL_ID` / `SCHEMA_VERSION` and `assertSegment` from `packages/protocol/src/envelope.js`. Do not copy `makeAddress` from `createRunResult`. `tests/protocol/schema.test.mjs` required `$defs` name list.
- Test scenarios:
  - Factory round-trip includes `protocol` and `schema_version: 1`. Covers AE3.
  - Decode rejects missing `schema_version`.
  - Schema test lists `ScreenshotResult`.
  - Gateway happy-path screenshot asserts those fields. MCP initialize still `2025-06-18`.
- Verification: `npm run test:protocol` plus gateway screenshot test.

### U4. Prove TIMEOUT and PORTAL_DENIED never call X11

- Goal: Consent failures other than `CANCELLED` have the same no-fallback proof.
- Requirements: R7. Covers AE4 / F3.
- Dependencies: none (may share U1 fake-helper style)
- Files: `tests/screen/capture.test.mjs`
- Approach: Table-drive the existing Wayland `auto` + X11 marker fixture for helper JSON `TIMEOUT` and `PORTAL_DENIED`. Optional: hanging helper plus short `timeoutMs` for parent-watchdog `TIMEOUT`.
- Patterns to follow: `'Wayland portal denial never falls back to X11'` (today `CANCELLED` only).
- Test scenarios:
  - Helper JSON `PORTAL_DENIED`: error code matches, X11 marker `ENOENT`.
  - Helper JSON `TIMEOUT`: same.
  - Optional parent watchdog `TIMEOUT`: same, no X11.
- Verification: `npm run test:screen`. Do not set `XDG_SESSION_TYPE=x11` in these cases.

### U5. Prove per-file retention timer unlinks

- Goal: `expires_at` is not only a response field.
- Requirements: R8. Covers AE5 / F4.
- Dependencies: none
- Files: `tests/gateway/screenshot.test.mjs`
- Approach: Re-arm path only: 0700 dir, managed PNG, backdated mtime such that `remainingMs` is ~100–400ms (same `utimes` pattern as the existing listen reconcile test), `listen()`, await past that tick, assert `ENOENT`, then `close()`. No `delayMs` hook on `armScreenshotExpiry`.
- Patterns to follow: `'gateway listen deletes expired screenshots and keeps live ones for TTL re-arm'` (does not wait for fire). Real short `setTimeout` awaits in `tests/jobs/group-kill.test.mjs`.
- Test scenarios:
  - Live file with tiny remaining TTL is unlinked after listen without a 60s sleep. Covers AE5.
  - `close()` still clears pending timers (existing behavior).
- Verification: Gateway screenshot test. Do not lower CLI/product min retention.

## Verification Contract

| Gate     | Command                                                                                        | Proves                     |
| -------- | ---------------------------------------------------------------------------------------------- | -------------------------- |
| Screen   | `npm run test:screen` or `node --test --test-reporter spec tests/screen/capture.test.mjs`      | R1 helper-level, R7        |
| Gateway  | `npm run test:gateway` or `node --test --test-reporter spec tests/gateway/screenshot.test.mjs` | R1 MCP, R3–R5, R8, R9, R10 |
| Protocol | `npm run test:protocol` (required, U3)                                                         | R5 / R6                    |
| Full     | `npm test` (includes `check:convergence`)                                                      | No suite regression        |
| Native   | Do not run `cargo` on laptop `joep`                                                            | Out of this slice          |

Behavioral evaluation: ChatGPT account and live portal clicks are canary, not this plan's gate.

## Definition of Done

Global: All five units landed on PR #17. `npm test` green. ADR/ARCHITECTURE/tool text match encoded cap. No `file_ref.path` strip. No X11 fallback. No CE/explainer dump in the product commit. Abandoned test hooks removed.

Per unit: U1 AE1 and AE6, U2 AE2, U3 AE3, U4 AE4, U5 AE5.

## System-Wide Impact

MCP agents lose pixels whenever encoded size exceeds 8 MiB (~6 MiB raw PNG typical). That is acceptable because omit is in-band (`image_omit_reason`) and refs remain. `file_ref.path` is still not a ChatGPT fetch URL. Portal consent stays human-only. Screenshot is not a `RunResult`; adding protocol fields must not pull in job identity. Audit/Brain must not start storing PNG bytes or helper stderr as a side effect of this slice.

## Risks

- Encoded cap changes behavior for PNGs in ~(6 MiB, 8 MiB] raw: image omitted where it previously embedded. Mitigation: metadata plus refs still succeed. Document in ADR.
- Details-only sanitization would leave stderr, helper JSON `message`/`uri`, or Node `fs` paths in the RPC body. Mitigation: U1 covers pipes, helper JSON, embed `-32603`, and post-forward allowlist.
- Remote `machine.screenshot` can return an unpatched node's dumps or oversize image. Mitigation: KTD3 rebuilds every forwarded error envelope; KTD1 applies encoded omit to forwarded success. Do not strip `file_ref.path` on forwarded success.
- A 60s retention sleep would flake CI. Mitigation: KTD5 short remaining TTL.
- Linear CHE-202 still says “X11 fallback where available”. Mitigation: follow ADR-0008, not the original issue text.

## Open Questions

None blocking. Deferred items live under Scope Boundaries.
