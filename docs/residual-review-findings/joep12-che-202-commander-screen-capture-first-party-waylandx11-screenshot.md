# Residual Review Findings

Source: LFG `ce-code-review` on CHE-202 screenshot P2 hardening, run `20260828-083809-7f93e302`.
Plan: `docs/plans/2026-08-28-001-fix-screenshot-p2-hardening-plan.md`
PR: https://github.com/GroepOnline/chefgroep-commander/pull/17

Applied in this slice: forwarded screenshot errors no longer copy remote `details` (including `backend`); portal happy-path capture test; protocol/SECURITY wording for ScreenshotResult and the encoded 8 MiB cap.

## Residual Review Findings

- **P1** `packages/gateway/src/server.mjs:370` — Remote screenshot hops abort at `RemoteDeviceRouter`'s 15s fetch timeout while local portal capture can run 27s. Not applied: adding a per-call timeout would be a new public API on `forward()`. [CHE-220](https://linear.app/chefgroepp/issue/CHE-220/align-remote-screenshot-timeout-with-portal-budget)
- **P1** `packages/gateway/src/server.mjs:121` — Encoded cap checks each `content[]` image independently; two under-cap images or a UTF-8 `data` string whose JS `.length` is under 8 MiB can still overflow the ChatGPT hop. Not applied: 75 confidence, single persona, not mechanical. [CHE-221](https://linear.app/chefgroepp/issue/CHE-221/cap-summed-mcp-screenshot-image-payload)
- **P1** `packages/gateway/src/server.mjs:362` — Screenshot forward runs before local bearer fail-closed. Not applied: existing contract routes remote `device_id` before local screen policy; changing that needs a product decision. [CHE-222](https://linear.app/chefgroepp/issue/CHE-222/authenticate-screenshot-hops-before-remote-forward)
- **P2** `packages/screen/src/index.js:45` — Watchdog `TIMEOUT` SIGTERMs the helper and keeps unbounded stdio buffers. Out of this slice. [CHE-223](https://linear.app/chefgroepp/issue/CHE-223/bound-screenshot-helper-stdio-and-sigterm)
- **P2** `packages/gateway/src/server.mjs:128` — Forwarded success with oversize `structuredContent.bytes` and no image block is not omitted. Single-persona P2; not applied. [CHE-224](https://linear.app/chefgroepp/issue/CHE-224/omit-forwarded-oversize-screenshot-success-blobs)
