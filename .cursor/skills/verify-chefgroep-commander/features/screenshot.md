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
- **Pass.** Typed `structuredContent` with `file_ref` / `blob_ref` and no
  leaked binary path in `/healthz`.
- **Skip.** Helper exit 2 only for JSON-RPC `-32005` (disabled), `-32007`
  (auth required), or `-32006` when `DISPLAY`/`WAYLAND_DISPLAY` are unset
  (`no-display`). Generic `http_rpc_error` is a **fail**, not a skip.
- **Proof.** Artifact includes either image metadata or the skip code.

## Gotchas

- A sanitizing MCP client collapses typed `SCREEN_CAPTURE_*` strings. Skip
  uses the numeric JSON-RPC codes (`-32005`, `-32007`, `-32006` without a
  display), not `http_rpc_error`.
- Other tools may still enumerate devices; that is not screenshot proof.
- Never commit capture bytes into git or Linear.
