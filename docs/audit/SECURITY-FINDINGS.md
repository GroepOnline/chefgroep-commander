# Security findings — donor 0.2.47

Pin: `9bd8422dd676d5ab93d977bcdcafb3ec58788bd3`. No live secrets are copied here. Production Desktop Commander was not modified.

Severity: `P0` blocker for treating donor as a sandbox; `P1` must fix before canary replace; `P2` later.

## P0 — `allowedDirectories` fail-open

- **Evidence:** `src/config-manager.ts` default `allowedDirectories: []`. `src/tools/filesystem.ts` `isPathAllowed`: empty list **or** `'/'` returns `true` for every path. Missing config falls back to `os.homedir()` and then writes that into config.
- **Impact:** “unset” is full filesystem, not deny. Home fallback contradicts Commander `docs/SECURITY.md`.
- **Desired:** empty list is fail-closed. No home default. Symlink/realpath checked against the allowlist.
- **Regression:** `tests/golden/donor-current-behavior.test.mjs` locks current donor text; Commander invariant is `tests/golden/config.test.mjs` (non-empty allowlist loaded). CHE-166 adds escape/symlink tests against `commanderd`.

## P0 — child environment is `{ ...process.env }`

- **Evidence:** `src/terminal-manager.ts` spawn `env: { ...process.env, TERM: 'xterm-256color' }`.
- **Impact:** daemon/service credentials (GitHub tokens, Vault, cloud keys) are inherited by every shell job.
- **Desired:** allowlist builder (`tests/golden/lib/session.mjs` `cleanEnv`). Secrets only via capability.
- **Regression:** `tests/golden/session-env.test.mjs`.

## P0 — `blockedCommands` is not a security boundary

- **Evidence:** `src/command-manager.ts` parses separators and `$()` but cannot see interpreter payloads, copied binaries, or `python -c`.
- **Impact:** UX denylist; trivial bypass.
- **Desired:** capabilities (ADR-0003). Keep regex as optional UX only.
- **Regression:** ADR + source lock that `extractCommands` exists; later policy tests.

## P1 — vendor telemetry and remote auth

- **Evidence:** `capture.ts` posts to `telemetry.desktopcommander.app` and a Cloud Run fallback (comment: bearer removed; unauthenticated ingest). `feature-flags.ts` pulls production JSON. `track-installation.js` on postinstall. Remote: OAuth device flow to `mcp.desktopcommander.app`, Supabase client with access/refresh tokens, 5-minute heartbeat. Tokens stored under `~/.desktop-commander-device/device.json`.
- **Impact:** third-party sees tool usage, device identity, and can receive session secrets. Matches the live `desktop-commander remote --persist-session` → `*.supabase.co` observation on laptop (do not print project secrets).
- **Desired:** zero vendor egress. Device identity is first-party keypairs later (CHE-167).
- **Regression:** `tests/egress/*`. CHE-162 strip.

## P1 — install-time binary download (`rg`)

- **Evidence:** `postinstall` → `verify-ripgrep.js`; `@vscode/ripgrep`; `scripts/download-all-ripgrep.cjs` hits GitHub releases.
- **Impact:** extra executable + supply chain. ADR-0004.
- **Desired:** embedded search, no `rg`. **Implemented by CHE-213** on the native Commander path; no external `rg` or `@vscode/ripgrep`.
- **Regression:** egress/dependency locks plus native search ownership/parity tests.

## P1 — URL fetch inside file read

- **Evidence:** `src/tools/filesystem.ts` imports `cross-fetch`; HTTP(S) sources are fetched with a 30s timeout.
- **Impact:** SSRF-ish from a “file read” tool if the agent is tricked into a URL.
- **Desired:** file reads are filesystem-only unless a distinct `network.egress` capability is granted.
- **Regression:** CHE-165/166.

## P2 — fuzzy edit / last-writer-wins

- **Evidence:** `src/tools/edit.ts` fuzzy threshold 0.7; no `expected_hash` optimistic concurrency. Writes are not temp+fsync+rename as a single contract.
- **Impact:** wrong occurrence replace; silent overwrite.
- **Desired:** transactional engine (CHE-165). Golden unique-occurrence + stale-hash: `tests/golden/files-search.test.mjs` (Commander invariant, not donor fuzzy).

## P2 — PID-only session identity

- **Evidence:** terminal sessions keyed by local PID in donor process maps.
- **Impact:** cannot route across devices; reconnect/PID reuse ambiguity.
- **Desired:** `<device_id>/<session_id>/<job_id>` (ADR-0002).
- **Regression:** CHE-163/164.

## P2 — process groups / zombies

- **Evidence:** donor uses spawn + timeout; PATHEXT repair on Windows. Linux process-group cleanup is incomplete versus Commander target (cgroups, kill process group, no orphans).
- **Desired:** supervisor in `commanderd` (CHE-164).
- **Regression:** `tests/golden/exec.test.mjs` timeout/cancel.

## P2 — audit/config in `~/.claude-server-commander`

- **Evidence:** `src/config.ts` `CONFIG_DIR = ~/.claude-server-commander`; tool history, feature-flag cache, `clientId` for analytics.
- **Impact:** mixes identity with telemetry. Golden tests must isolate `HOME`.
- **Desired:** Commander-owned state dir; no `clientId` analytics.

## Remote/auth paths that can leak to third parties

| Path | Third party |
| --- | --- |
| postinstall tracker | telemetry.desktopcommander.app |
| capture() | same + Cloud Run |
| flags | desktopcommander.app |
| open welcome | browser + desktopcommander.app |
| feedback | tally.so |
| device OAuth | mcp.desktopcommander.app |
| Realtime | Supabase project behind hosted URL |
| ripgrep | GitHub releases |

No token values are recorded in this document.

## Production boundary

Findings are from the vendored snapshot and read-only inspection of the laptop package version string (`0.2.47`). The running user service was not restarted or reconfigured.
