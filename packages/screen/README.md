# @chefgroep/commander-screen

First-party device-local screen capture for ChefGroep Commander.

Linux behavior:

- Wayland uses `org.freedesktop.portal.Screenshot` through XDG Desktop Portal.
- Portal denial/cancellation/timeout is final; Wayland never falls back to X11.
- X11 uses `gnome-screenshot` only when `XDG_SESSION_TYPE=x11` and a `DISPLAY` exists.
- The helper gets an allowlisted desktop environment; service secrets are not inherited.
- Captures are written to an owner-only local state directory (`0700`) as `0600` PNG files with size/signature/SHA-256 verification.
- Managed files expire after 15 minutes by default (`COMMANDER_SCREEN_RETENTION_MS`, min 1 minute, max 24 hours), with startup cleanup after crashes. Startup also reschedules deletion timers for not-yet-expired captures so files never outlive retention across a restart.
- Captures are rate limited to 12 per minute by default (`COMMANDER_SCREEN_PER_MINUTE`, min 1, max 600) to bound disk usage from a trusted caller.
- No screenshot bytes are copied into terminal output.

The MCP gateway exposes this as `machine.screenshot` only through a dedicated trusted `screen.capture` policy. The tool is advertised even when disabled, but calls fail closed with `SCREEN_CAPTURE_DISABLED` until `COMMANDER_SCREEN_CAPTURE=1` is configured. Enabling it also requires `COMMANDER_BEARER_TOKEN_FILE`; the CLI refuses to start an enabled screenshot surface without bearer authentication.

The current implementation captures the active desktop. Multi-monitor selection is intentionally not part of the first contract; interactive portal selection can be requested when needed.
