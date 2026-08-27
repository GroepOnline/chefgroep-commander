# @chefgroep/commander-screen

First-party device-local screen capture for ChefGroep Commander.

Linux behavior:

- Wayland prefers `org.freedesktop.portal.Screenshot` through XDG Desktop Portal.
- The portal remains the authority for desktop permission/consent.
- X11 falls back to `gnome-screenshot` only when a `DISPLAY` exists.
- Captures are written to a private local state directory with PNG metadata and SHA-256.
- No screenshot bytes are copied into terminal output.

The MCP gateway exposes this as `machine.screenshot` only through a dedicated trusted `screen.capture` policy. The tool is advertised even when disabled, but calls fail closed with `SCREEN_CAPTURE_DISABLED` until `COMMANDER_SCREEN_CAPTURE=1` is configured on that device.

The current implementation captures the active desktop. Multi-monitor selection is intentionally not part of the first contract; interactive portal selection can be requested when needed.
