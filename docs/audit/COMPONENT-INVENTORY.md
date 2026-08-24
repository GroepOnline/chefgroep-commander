# Component inventory — Desktop Commander 0.2.47

Pin: `9bd8422dd676d5ab93d977bcdcafb3ec58788bd3`. Dispositions are for Commander, not a privacy-fork clone.

File-level machine list: `docs/audit/REMOVAL-MANIFEST.json` (**88** rows: KEEP TEMPORARILY 11, REWRITE 20, REMOVE 41, INVESTIGATE 16).

Extra vs the grouped table below:

- `src/server.ts` registers **24** MCP tools plus UI resources; `src/index.ts` also handles `setup` / `remove` / `remote`.
- No in-process auto-updater in 0.2.47. Closest binary fetch: Puppeteer Chrome for PDF (`src/tools/pdf/markdown.ts`, `ensureChromeAvailable` at startup).
- `getAllowedDirs()` writes **home** into config when `allowedDirectories` is *missing*; empty array is a different fail-open (full FS).
- `trackTools` / `toolHistory` are INVESTIGATE (possible local audit seed), not automatic REMOVE.
- UI widgets and PDF/Excel/image/DOCX stay INVESTIGATE for M0 strip vs defer; Chrome PDF path is REMOVE.

| Disposition | Meaning |
| --- | --- |
| KEEP TEMPORARILY | useful client-facing behavior until protocol/`commanderd` exists |
| REWRITE | keep the contract; replace the implementation |
| REMOVE | must not ship in Commander runtime |
| INVESTIGATE | need a later spike (usually CHE-164/165) |

## MCP transport / server

| Path | Disposition | Notes |
| --- | --- | --- |
| `src/index.ts`, `src/server.ts`, `src/custom-stdio.ts`, `src/bootstrap.ts` | KEEP TEMPORARILY then REWRITE | MCP facade only (ADR-0001). Golden: exec/files via first-party harness, not by treating `server.ts` as architecture. |
| `src/handlers/*` | KEEP TEMPORARILY | tool dispatch |
| `src/tools/schemas.ts`, `src/tools/prompts.ts` | KEEP TEMPORARILY | compatibility schemas |

**REWRITE tests:** `tests/golden/exec.test.mjs`, `tests/golden/files-search.test.mjs`.

## Terminal / PTY / processes / jobs

| Path | Disposition | Notes |
| --- | --- | --- |
| `src/terminal-manager.ts` | REWRITE | spawn + `{...process.env}`; PID-keyed sessions. Behavior to keep: timeout, output buffer, background. |
| `src/command-manager.ts` | REMOVE as auth; KEEP TEMPORARILY as UX | `blockedCommands` parser |
| `src/tools/process.ts`, `src/tools/improved-process-tools.ts` | REWRITE | start/read/interact/kill round-trips — the pain `machine.run` replaces |
| `src/utils/process-detection.ts`, `src/utils/withTimeout.ts` | KEEP TEMPORARILY | |
| `src/types/caffeinate.d.ts` + optional `caffeinate` | REMOVE | macOS idle prevention; not core |

**REWRITE tests:** exec timeout/cancel/incremental. **INVESTIGATE:** true PTY vs pipe, reconnect (CHE-164).

## Filesystem / edit / search

| Path | Disposition | Notes |
| --- | --- | --- |
| `src/tools/filesystem.ts` | REWRITE | URL fetch via `cross-fetch`; allowlist fail-open |
| `src/tools/edit.ts`, `src/tools/fuzzySearch*.ts` | REWRITE (exact/unique); REMOVE fuzzy core from product | fuzzy 0.7 is not Commander spec |
| `src/handlers/filesystem-handlers.ts`, `edit-search-handlers.ts`, `search-handlers.ts` | KEEP TEMPORARILY | |
| `src/search-manager.ts`, `src/utils/ripgrep-resolver.ts`, `src/npm-scripts/verify-ripgrep.ts`, `@vscode/ripgrep` | REMOVE binary; REWRITE search | ADR-0004. Transitional Node walker is CHE-162. |
| `src/utils/files/text.ts`, `lineEndingHandler.ts` | KEEP TEMPORARILY | |
| `src/utils/files/{pdf,excel,docx,image,binary,factory}.ts` | REMOVE from headless core | document stack |
| `src/tools/pdf/**` | REMOVE | |
| `exceljs`, `sharp`, `md-to-pdf`, `@opendocsg/pdf2md`, TipTap | REMOVE | |

**REWRITE tests:** `tests/golden/files-search.test.mjs`. **REMOVE behavior lost:** in-app PDF/Excel/image editors, fuzzy “close enough” edits.

## Config

| Path | Disposition | Notes |
| --- | --- | --- |
| `src/config.ts`, `src/config-manager.ts`, `src/config-field-definitions.ts`, `src/tools/config.ts` | REWRITE | isolate HOME; telemetry flags; empty allowlist |
| `config.json` (repo) | INVESTIGATE | sample only |

**Tests:** `tests/golden/config.test.mjs`, donor-current-behavior lock.

## Telemetry / A-B / onboarding / feedback / promo

| Path | Disposition | Behavior lost on REMOVE |
| --- | --- | --- |
| `src/utils/capture.ts` | REMOVE | vendor analytics |
| `src/utils/usageTracker.ts`, `trackTools.ts`, `toolHistory.ts` | REMOVE | usage prompts / local tool log analytics |
| `src/utils/ab-test.ts`, `mcp-ui-ab-test.ts` | REMOVE | remote A/B |
| `src/utils/feature-flags.ts` | REMOVE | hosted flags |
| `src/utils/welcome-onboarding.ts`, `src/data/onboarding-prompts.json` | REMOVE | first-run prompts |
| `src/utils/open-browser.ts`, `src/utils/dockerPrompt.ts` | REMOVE | welcome page / Docker upsell |
| `src/tools/feedback.ts` | REMOVE | Tally form |
| `src/ui/**`, `src/ui/shared/ui-event-tracker.ts` | REMOVE from daemon | file-preview / config-editor widgets |
| `track-installation.js`, setup/uninstall `*-claude-server.js` | REMOVE phone-home; INVESTIGATE first-party install later | Claude Desktop installer + telemetry |
| `1080_60.mp4`, screenshots, testimonials (omitted from vendor) | REMOVE | marketing |

## Hosted remote / Supabase

| Path | Disposition | Behavior lost |
| --- | --- | --- |
| `src/remote-device/**` | REMOVE | `desktop-commander remote`, device OAuth, Supabase Realtime, persist-session |
| `@supabase/supabase-js` | REMOVE | |
| `src/npm-scripts/remote.ts` | REMOVE | |

Replacement is CHE-167 (stateless gateway + Tailscale), not a vendor clone.

## HTTP / WebSocket / updates

| Path | Disposition |
| --- | --- |
| `cross-fetch` in filesystem | REMOVE for file reads |
| Supabase Realtime WebSocket | REMOVE |
| `scripts/publish-release.cjs`, version bump | REMOVE from runtime; keep human release process first-party |
| `src/version.ts` | KEEP TEMPORARILY (local version string only) |
| auto-update of MCP via npm `latest` | REMOVE silent restore path |

## Install / binaries

| Path | Disposition |
| --- | --- |
| `package.json` `postinstall` | REMOVE |
| `install.sh`, `install-docker.*`, Dockerfile | REMOVE as product installers (docs only if needed) |
| `nexe` / packed binaries | REMOVE |

## Environment / secrets

| Path | Disposition |
| --- | --- |
| spawn env spread | REWRITE allowlist |
| `clientId` in config | REMOVE analytics identity |
| `~/.desktop-commander-device/device.json` | REMOVE vendor token store |

## Counts

Grouped sections above are the narrative. File-level SSOT is `REMOVAL-MANIFEST.json`: KEEP TEMPORARILY 11, REWRITE 20, REMOVE 41, INVESTIGATE 16 (88 total).
