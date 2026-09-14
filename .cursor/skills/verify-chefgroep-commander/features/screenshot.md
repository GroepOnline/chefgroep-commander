# machine.screenshot

Screenshot is an authenticated hop: the gateway must know the caller before
forwarding capture. Without a display or without screen policy, the honest
result is skip or a typed error, not a fake image.

## Sub-features

- `shot-auth` requires bearer/OAuth when screen capture is enabled.
- `shot-local` captures on the addressed `device_id` when a backend exists.
- `shot-skip` reports skip when the VM has no portal/display.

## How to get to it (user POV)

- MCP `tools/call` name `machine.screenshot` with `device_id`.
- Cloud: usually no desktop portal; expect skip or `SCREEN_CAPTURE_*`.

## Driving it with drive-mcp

Preconditions:

- Doctor + MCP session on the same URL.
- Do not enable `COMMANDER_SCREEN_CAPTURE` on the shared Cloud gateway from
  this skill (that process is not yours to reconfigure).

- **Probe.** Run
  `node .cursor/skills/verify-chefgroep-commander/helpers/drive-mcp.mjs --url http://127.0.0.1:18791/mcp --feature screenshot --out artifacts/screenshot.json`.
- **Pass.** `structuredContent` validates as the full `ScreenshotResult`
  schema, matches the requested `device_id`, and has both `file_ref` and
  `blob_ref`; `/healthz` must not leak the binary path.
- **Skip.** Helper exit 2 only for JSON-RPC `-32005` (disabled) or `-32007`
  (auth required). Every `-32006` capture, integrity, or decode failure is a
  **failure**, even on a headless host; sanitized MCP responses do not retain
  enough evidence to distinguish a genuine no-display condition.
- **Proof.** Artifact includes either image metadata or the skip code.

## Gotchas

- The transport sanitizes `-32006` error details, so this helper fails closed
  instead of inferring no-display from local environment variables. A future
  no-display skip requires an end-to-end typed signal that survives transport.
- Other tools may still enumerate devices; that is not screenshot proof.
- Never commit capture bytes into git or Linear.
