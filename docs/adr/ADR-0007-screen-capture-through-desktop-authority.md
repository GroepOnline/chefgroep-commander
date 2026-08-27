# ADR-0007 — Screen capture through desktop authority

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

On Linux, the device-local implementation uses XDG Desktop Portal first. The portal remains the authority for permission and interactive consent. X11 may use a local desktop screenshot helper when a real `DISPLAY` is present.
The MCP response contains structured metadata, a local file reference and a content-addressed SHA-256 blob reference. Screenshot bytes are not emitted as an unbounded terminal/base64 dump. A typed MCP image payload is allowed only below the 8 MiB response cap; references remain authoritative.

## Security consequences

- `screen.capture` is rejected for the sandboxed policy class.
- Trusted policies must grant it explicitly; trusted execution alone is insufficient.
- Desktop portal denial/cancellation is returned as a structured failure and is never bypassed.
- Capture artifacts stay device-local by default and use the Commander state directory.
- No external telemetry, hosted screenshot service or vendor remote transport is introduced.
- Enabling this capability is a device-level operational decision via `COMMANDER_SCREEN_CAPTURE=1`.

## Current scope

The first contract captures the active desktop. It does not promise deterministic per-monitor selection. This keeps the API correct for a single-output desktop and lets the portal own interactive selection where available. A later extension may add output/region selectors only when the platform backends can represent them consistently.

## Validation

Acceptance requires policy tests, gateway schema/routing tests, backend failure tests and a real portal capture on a Linux canary without restarting or modifying vendor Desktop Commander.
