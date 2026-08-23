# packages/mcp-compat

Transitional MCP facade for ChefGroep Commander (CHE-162).

Derived from Desktop Commander MCP **0.2.47** at upstream commit `9bd8422dd676d5ab93d977bcdcafb3ec58788bd3` (MIT). The frozen donor remains under `vendor/upstream-desktop-commander/` and is **not** modified.

## Purpose

First-party runtime without vendor telemetry, hosted remote, or headless document/UI bloat. Keeps exec, file, and search behavior needed for golden compatibility tests until `commanderd` replaces this layer.

## Intentional removals

See `docs/audit/CHE-162-STRIP.md`.

## Commander invariants (differs from donor)

| Invariant | mcp-compat | vendor donor |
|-----------|------------|--------------|
| `allowedDirectories: []` | **Fail closed** (deny all paths) | Fail open (home dir / full fs) |
| Child process env | Allowlist (`PATH`, `HOME`, `USER`, `TERM`, `LANG`, `TZ`, `TMPDIR`, `SHELL`) | Spreads full `process.env` |
| Search | TRANSITIONAL in-process Node regex walker (ADR-0004) | External `@vscode/ripgrep` binary |
| Network egress | Zero vendor hosts at runtime | Telemetry, flags, remote, install hooks |

## Do not wire to live Desktop Commander

Do not point production MCP clients at this package while the live `~/.local/bin/desktop-commander` service remains the operator default.
