# packages/mcp-compat

Transitional MCP facade for ChefGroep Commander (CHE-162 strip, CHE-163 protocol seam).

Derived from Desktop Commander MCP **0.2.47** at upstream commit `9bd8422dd676d5ab93d977bcdcafb3ec58788bd3` (MIT). The frozen donor remains under `vendor/upstream-desktop-commander/` and is **not** modified.

## Purpose

First-party compatibility facade without vendor telemetry, hosted remote, or headless document/UI bloat. It preserves donor-facing tool shapes while provider-neutral Commander policy/protocol and configured native `commanderd` own process/task/search execution paths.

## Intentional removals

See `docs/audit/CHE-162-STRIP.md`.

## Commander invariants (differs from donor)

| Invariant | mcp-compat | vendor donor |
|-----------|------------|--------------|
| `allowedDirectories: []` | **Fail closed** (deny all paths) | Fail open (home dir / full fs) |
| Child process env | Allowlist (`PATH`, `HOME`, `USER`, `TERM`, `LANG`, `TZ`, `TMPDIR`, `SHELL`) | Spreads full `process.env` |
| Search | Native `commanderd` preferred; in-process Node only when native is not configured | External `@vscode/ripgrep` binary |
| Network egress | Zero vendor hosts at runtime | Telemetry, flags, remote, install hooks |

## Protocol seam (CHE-163)

`write_file` and `start_process` return the donor text **and** a structured `RunResult` (`packages/protocol`, via `src/protocol-adapter.js`). Routing identity is `device_id/session_id/job_id`. PID stays a local attribute. No new vendor tools in `server.ts`.

## Do not wire to live Desktop Commander

Do not point production MCP clients at this package while the live `~/.local/bin/desktop-commander` service remains the operator default.
