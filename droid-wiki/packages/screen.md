# Screen capture

## Purpose

Screen capture is a trusted, explicitly authenticated desktop capability. It produces verified PNG metadata and optional bounded MCP image content.

## Capture path

`captureScreen` in `packages/screen/src/index.js` selects the desktop-authorized path and gives the helper an allowlisted environment. Wayland uses `packages/screen/src/xdg-portal.mjs`; portal denial, cancellation or timeout must not fall back to X11. X11 is selected only for an explicitly reported X11 session.

`packages/gateway/src/server.mjs` enforces caller and remote-hop authentication, capture policy, serialized budget accounting and image caps. `ScreenshotResult` is device-scoped, not a RunResult with invented job identifiers.

## Retention and bounds

Managed images are private device-local files. Default retention is 15 minutes; startup reconciliation deletes expired files and re-arms remaining timers. The CLI defaults to 12 captures/minute, 32 files and 256 MiB live storage. Typed image base64 is capped at 8 MiB characters; larger valid images retain references with an omission reason.

## Modification

Add tests for consent refusal, helper failure, metadata integrity, restart retention and authenticated remote forwarding. Do not bypass desktop authority or silently export captures.

See [security](../security.md), [API](../api.md) and [testing](../development/testing.md).

## Key source files

| File | Purpose |
| --- | --- |
| `packages/screen/src/index.js` | Capture, metadata and retention |
| `packages/screen/src/xdg-portal.mjs` | Portal-authorized helper |
| `packages/gateway/src/forward-auth-adapter.mjs` | Remote-hop authorization |
| `tests/screen/capture.test.mjs` | Direct capture behavior |
| `tests/gateway/screenshot.test.mjs` | Gateway and forwarded capture behavior |

## Scope and history

2 source files; 1 direct screen test file plus gateway screenshot tests. The root npm test glob does not include tests/screen. See [measurement limits](../by-the-numbers.md).
