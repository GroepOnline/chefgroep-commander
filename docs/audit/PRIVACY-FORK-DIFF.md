# Privacy fork diff — `delano/DesktopCommanderMCP-with-privacy`

Research only. **Do not copy fork code into Commander vendor.**

## Compared

| Repo | Ref | Role |
| --- | --- | --- |
| `wonderwhy-er/DesktopCommanderMCP` | tag `v0.2.47`, commit `9bd8422dd676d5ab93d977bcdcafb3ec58788bd3` | Primary donor (`vendor/upstream-desktop-commander/`) |
| `delano/DesktopCommanderMCP-with-privacy` | `main` HEAD `ae0cb827c2e71b6295b3a920a5486d81850d67d9` | Privacy research reference only |

Machine-readable pin: `upstream.lock.json`.

## License and provenance

Both MIT, same copyright: Copyright (c) 2024-2025 Eduard Ruzga and Desktop Commander Contributors.

| Field | Donor (0.2.47) | Privacy fork |
| --- | --- | --- |
| npm | `@wonderwhy-er/desktop-commander@0.2.47` | `desktop-commander-with-privacy@0.2.6` |
| Commit date | 2026-08-04 | 2026-07-21 (HEAD merge) |

MIT would allow a copy with attribution. Policy still forbids a blind merge: stale baseline, missing 0.2.47 subsystems, no provenance chain to our pin.

Repo `pushed_at` was observed as 2025-11-18; GitHub commits on `main` go through 2026-07-21. Treat the November timestamp as metadata only. The **version gap** is the pin: fork **0.2.6** vs donor **0.2.47**.

## What the fork stubs or deletes

Useful as a *checklist*, not as source:

- `capture.ts` no-op (keeps `sanitizeError`)
- no `track-installation.js` / Claude setup-uninstall scripts
- no `feature-flags.ts`, `open-browser.ts`, `welcome-onboarding.ts`, `dockerPrompt.ts`
- feedback is GitHub-issue text, not Tally
- `usageTracker` feedback/onboarding prompts disabled

The fork **never had** `src/remote-device/**`, `@supabase/supabase-js`, or `mcp.desktopcommander.app`. CHE-162 must strip those from **0.2.47**, not from the fork.

Fork `usageTracker.ts` still calls no-op `capture()` on errors — incomplete even as a pattern. Do not vendor it.

## What 0.2.47 still has (strip from donor)

Telemetry proxy, flags CDN, Tally, welcome browser, onboarding injection, install-time `postinstall` tracker, UI A/B, **Supabase remote-device**. PostHog/Sentry are comments/fixtures only in 0.2.47, not runtime SDK deps.

## Conclusion

CHE-162 strips the pinned donor SHA. The fork validates categories (no telemetry, no flags, no Tally, no welcome browser). It is not a 0.2.47 equivalent and must not be merged.
