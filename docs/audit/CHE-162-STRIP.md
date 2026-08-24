# CHE-162 strip manifest

Issue: [CHE-162](https://linear.app/chefgroepp/issue/CHE-162/commander-m0-strip-telemetry-vendor-remote-and-headless-bloat)

Donor pin: `9bd8422` (Desktop Commander 0.2.47). Stripped copy lives in `packages/mcp-compat/src/`. Frozen donor unchanged in `vendor/upstream-desktop-commander/`.

## Removed intentionally

| Component | Reason | Behavior lost |
|-----------|--------|---------------|
| `capture.ts` / analytics | Vendor telemetry | Events to `telemetry.desktopcommander.app` |
| `usageTracker.ts` | Usage nag / identity | Feedback prompts, onboarding stats |
| `trackTools.ts` | Per-tool telemetry | Tool-call analytics |
| `ab-test.ts` / `feature-flags.ts` | Hosted experiments | `desktopcommander.app/flags` fetch |
| `welcome-onboarding.ts` / `open-browser.ts` | Promotional flows | Welcome browser, first-run URLs |
| `dockerPrompt.ts` | Vendor prompt injection | Docker usage nags |
| `feedback.ts` | Tally callback | In-tool feedback to `tally.so` |
| `remote-device/` + Supabase | Hosted remote plane | `mcp.desktopcommander.app` persist-session |
| `ui/` widgets | MCP UI previews | Config editor, file-preview resources |
| `tools/pdf/`, `utils/files/` (Excel/image/docx) | Headless bloat | PDF/Excel/image/docx handlers |
| `@vscode/ripgrep` / `verify-ripgrep` | ADR-0004 | External `rg` download |
| `track-installation.js` postinstall | Install phone-home | npm install telemetry |
| Fuzzy search (`fuzzySearch*.ts`) | Not core | Levenshtein edit fallback |
| URL fetch reads | Egress surface | `cross-fetch` remote file reads |

## Rewritten (Commander invariants)

| Area | Change |
|------|--------|
| `terminal-manager.ts` | Child env allowlist instead of `...process.env` |
| `tools/filesystem.ts` | Empty `allowedDirectories` fails closed |
| `search-manager.ts` | TRANSITIONAL Node recursive regex walker (no external binary) |
| `index.ts` | No setup/remove/remote/chrome bootstrap |
| `config-manager.ts` | `telemetryEnabled` default `false`; opt-out is no-op |

## Not stripped yet (follow-up)

- `toolHistory` / `get_recent_tool_calls` (local session memory, no egress)
- Command blocklist regex (`command-manager.ts`) — UX guard only per ADR-0003
- Legacy schema entries for removed tools in `tools/schemas.ts` (unused at runtime)
- Dead remote-attribution stubs in `server.ts` (`currentCallIsRemote`); no hosted remote path remains
- Full TypeScript build / dist packaging (source-only transitional tree)
- Rust `commanderd` embedded search (CHE-165 target)

## Verification

- Golden tests under `tests/golden/` remain green (behavior intent, not donor bugs)
- `tests/egress/static-hosts.test.mjs` proves vendor documents known hosts; mcp-compat has zero vendor URLs
- `npm test` from repo root
