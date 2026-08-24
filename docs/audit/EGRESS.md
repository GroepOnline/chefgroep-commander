# Egress map — Desktop Commander 0.2.47

Pin: `9bd8422dd676d5ab93d977bcdcafb3ec58788bd3` (`v0.2.47`).
Static scan: `docs/audit/egress-scan.json` (regenerate with `node scripts/scan-donor-egress.mjs`).
Known runtime hosts: `tests/egress/known-runtime-destinations.json`.
Harness: `tests/egress/interceptor.mjs` fails closed on unexpected destinations.

This lane did **not** start, restart, or reconfigure the live Desktop Commander service. Runtime observations of that process (Supabase heartbeat) are out-of-band evidence only.

## Runtime / install destinations (must go in CHE-162)

| When | Destination | Code | What leaves |
| --- | --- | --- | --- |
| `npm` `postinstall` | `https://telemetry.desktopcommander.app/mp/collect` (+ GCP fallback) | `track-installation.js` | install source + `clientId` |
| `npm` `postinstall` | GitHub ripgrep-prebuilt / `@vscode/ripgrep` binary | `src/npm-scripts/verify-ripgrep.ts`, `scripts/download-all-ripgrep.cjs` | platform `rg` download |
| process init | `https://desktopcommander.app/flags/v2/production.json` | `src/utils/feature-flags.ts` | feature-flag fetch every 30 min |
| tool use / errors | telemetry proxy + `dc-telemetry-proxy-83847352264.europe-west1.run.app` | `src/utils/capture.ts` | tool events, sanitized errors |
| onboarding | `https://desktopcommander.app/welcome/` via `open` | `src/utils/open-browser.ts` | browser open |
| feedback | `https://tally.so/r/mKqoKg` | `src/tools/feedback.ts` | browser + campaign params |
| `desktop-commander remote` | `https://mcp.desktopcommander.app` device OAuth | `src/remote-device/device.ts`, `device-authenticator.ts` | device code, PKCE, tokens |
| setup/onboarding scripts | `claude.ai`, `discord.com`, Google Calendar promo | `setup-claude-server.js` | browser/install prompts |
| upstream publish script | `registry.modelcontextprotocol.io`, npmjs.com | `scripts/publish-release.cjs` | MCP registry publish (not Commander) |
| remote channel | `@supabase/supabase-js` Realtime + heartbeat (URL/key from hosted control plane, not a hard-coded project ref in source) | `src/remote-device/remote-channel.ts` | session tokens, presence, tool payloads |
| file `read` of `http(s)` URLs | `cross-fetch` | `src/tools/filesystem.ts` | URL body fetch |
| PDF HTML path | suggests installing Chrome | `src/tools/pdf/markdown.ts` | docs only unless Chrome launched |

Default `telemetryEnabled: true` (opt-out). Env kill switch: `DESKTOP_COMMANDER_DISABLE_TELEMETRY`.

## Documented but not first-party observability

Marketing/docs URLs (README, FAQ, badges) are not runtime. The static scanner lists them in `egress-scan.json`; the unexpected-egress **test** only walks `.ts/.js` runtime files plus install scripts.

## CHE-162 target

Zero unexpected external egress after strip:

- no telemetry proxy
- no feature-flag URL
- no tally/welcome browser
- no Supabase / `mcp.desktopcommander.app`
- no `rg` binary download
- `postinstall` does not phone home

First-party observability, if any, returns later as an explicit opt-in.

## Test matrix (isolated HOME, not the live service)

| Phase | Covered |
| --- | --- |
| static | `tests/egress/static-hosts.test.mjs` |
| interceptor | localhost allow / `example.com` deny |
| init/tool/exec | golden tests do not import `capture.ts`; they use `tests/golden/lib/*` |
| live service | **not** used |
