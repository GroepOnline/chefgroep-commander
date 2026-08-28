# @chefgroep/commander-screen

First-party device-local screen capture for ChefGroep Commander.

Linux behavior:

- Wayland uses `org.freedesktop.portal.Screenshot` through XDG Desktop Portal.
- Portal denial/cancellation/timeout is final; Wayland never falls back to X11.
- X11 uses `gnome-screenshot` only when `XDG_SESSION_TYPE=x11` and a `DISPLAY` exists.
- The helper gets an allowlisted desktop environment; service secrets are not inherited.
- Captures are written to an owner-only local state directory (`0700`) as `0600` PNG files with size/signature/SHA-256 verification. The default path is `$XDG_STATE_HOME/chefgroep-commander/screens` (not `os.tmpdir()`). A helper write that later fails `metadataFor()` is unlinked inside `captureScreen()`.
- Managed files expire after 15 minutes by default (`COMMANDER_SCREEN_RETENTION_MS`, min 1 minute, max 24 hours). Startup reconciliation deletes expired files and re-arms remaining TTL for live files.
- Enabled capture is rate-limited (12/min, `COMMANDER_SCREEN_PER_MINUTE`, 1–600) and bounded by a live disk budget (32 files / 256 MiB).
- Portal timeout is 25s in the GLib helper; the parent watchdog is 2s longer so a typed `TIMEOUT` wins.
- No screenshot bytes are copied into terminal output.

The MCP gateway exposes this as `machine.screenshot` only through a dedicated trusted `screen.capture` policy. The tool is advertised even when disabled, but calls fail closed with `SCREEN_CAPTURE_DISABLED` until `COMMANDER_SCREEN_CAPTURE=1` is configured. Enabling it also requires `COMMANDER_BEARER_TOKEN_FILE`; the CLI refuses to start an enabled screenshot surface without bearer authentication.

The current implementation captures the active desktop. Multi-monitor selection is intentionally not part of the first contract; interactive portal selection can be requested when needed.
