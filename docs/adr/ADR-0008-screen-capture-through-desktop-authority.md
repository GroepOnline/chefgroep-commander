# ADR-0008 — Screen capture through desktop authority

Status: Accepted

## Context

ChefGroep Commander needs a first-party way for ChatGPT and other callers to request a screenshot from an explicit device. Vendor Desktop Commander cannot be a dependency of the replacement contract.

Modern Linux desktops, especially Wayland/GNOME, intentionally restrict arbitrary background screen capture. Direct D-Bus calls to GNOME Shell can be denied even when the process has broad filesystem or sudo rights. Treating root access as permission to bypass the desktop security model would be the wrong boundary.

## Decision

Add a dedicated trusted-only capability:

`screen.capture`

Expose one MCP operation:

`machine.screenshot`

The operation always requires `device_id`. It is routable through the existing private device router and is disabled unless the target device explicitly enables screen capture.

On Linux, Wayland and unknown desktop sessions use XDG Desktop Portal and keep the portal authoritative for permission and interactive consent. A portal denial, cancellation or timeout is returned directly and **never** falls back to X11. Native X11 capture is selected only when the active session explicitly reports `XDG_SESSION_TYPE=x11` and has a real `DISPLAY`.

The MCP response contains structured metadata, a local file reference and a content-addressed SHA-256 blob reference. Screenshot bytes are not emitted as an unbounded terminal dump. A typed MCP image payload is allowed only when its base64 `data` string is at most 8 MiB (`8 * 1024 * 1024` characters). Raw PNG size is not the wire cap: a just-under-8-MiB PNG can encode larger than 8 MiB and is then omitted with `image_omit_reason: encoded_size_cap`. `include_image: false` omits with `caller_declined` and does not measure encoded size. The gateway verifies file size and SHA-256 again immediately before embedding. `file_ref.path` stays a device-local path, not a ChatGPT fetch URL.

## Security consequences

- `screen.capture` is rejected for the sandboxed policy class.
- Trusted policies must grant it explicitly; trusted execution alone is insufficient.
- Desktop portal denial/cancellation is returned as a structured failure and is never bypassed.
- Enabling screen capture requires gateway bearer authentication; `COMMANDER_SCREEN_CAPTURE=1` without `COMMANDER_BEARER_TOKEN_FILE` fails startup.
- The helper receives an allowlisted desktop environment, not the service's complete environment or unrelated secrets.
- Capture artifacts stay device-local in an owner-only directory (`0700`) and are normalized to `0600` files.
- Helper write plus later `metadataFor()` failure unlinks the PNG inside `captureScreen()`; the gateway never sees an orphan path.
- Portal GLib timeout matches the parent helper timeout (25s); the parent watchdog is 2s longer so a typed `TIMEOUT` wins over SIGTERM.
- Managed screenshots have bounded retention: 15 minutes by default, configurable from 1 minute to 24 hours. Per-capture timers delete files; startup reconciliation both removes already-expired files and re-arms remaining TTL for live files.
- Enabled capture consumes a rate limit (default 12/min via `COMMANDER_SCREEN_PER_MINUTE`, 1–600) and a live disk budget (32 files / 256 MiB) so a trusted caller cannot fill the disk.
- No external telemetry, hosted screenshot service or vendor remote transport is introduced.
- Enabling this capability is a device-level operational decision via `COMMANDER_SCREEN_CAPTURE=1`.

## Current scope

The first contract captures the active desktop. It does not promise deterministic per-monitor selection. This keeps the API correct for a single-output desktop and lets the portal own interactive selection where available. A later extension may add output/region selectors only when the platform backends can represent them consistently.

## Validation

Acceptance requires policy tests, gateway schema/routing tests, backend failure tests and a real portal capture on a Linux canary without restarting or modifying vendor Desktop Commander.
