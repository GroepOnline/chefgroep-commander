# Commander MCP Apps lifecycle regression evidence

## Scope

Baseline: `37fc7596042e43b03985404ba711a4595050fd07` (source version 0.3.10).
Changed runtime: the two self-contained HTML resources in `packages/gateway/ui`.
The gateway's device routing, policy, OAuth configuration and public tool names
are unchanged. Both views keep their existing `ui://` resource identities.

## Reproduction against the original widgets

Use `tests/gateway/app-bridge-lifecycle.test.mjs` from this revision; it registers
20 tests. Copy that exact file into a fresh temporary tree, preserving its
relative path. Materialize the baseline workspace and devices HTML with
`git show 37fc7596042e43b03985404ba711a4595050fd07:packages/gateway/ui/NAME.html`
under the same relative paths. Run:

```sh
node --test --test-reporter spec tests/gateway/app-bridge-lifecycle.test.mjs
```

Result on the original widgets: **20 tests, 1 pass, 19 fail, 0 skipped**.
The passing case verifies that an uncommitted repository may have a null head.
The same exact tests pass against the corrected widgets: **20 pass, 0 fail**.

The cases exercise advertised host capabilities, independent JSON-RPC request
IDs, malformed error envelopes, teardown during initialization and refresh,
late replies, removal of message/pagehide listeners, unknown protocols, mobile
safe areas, dynamic size notifications, every required workspace output field,
and preservation of the last valid snapshot after an incomplete refresh.

The review follow-up was separately reproduced against
`59ea24ff2c9661c5fd7db7adae7fe0198a5a5b94`: **20 tests, 13 pass, 7 fail**.
Those seven failures identify missing listener cleanup, missing resize
notifications and incomplete workspace validation. They pass after correction.

## Focused verification

Executed on Node 22.23.5:

```sh
node scripts/local-verify.mjs \
  tests/gateway/app-widget.test.mjs \
  tests/gateway/gemini-agy-compat.test.mjs \
  tests/gateway/app-bridge-lifecycle.test.mjs \
  tests/gateway/app-package.test.mjs \
  tests/ci/test-timing-events.test.mjs
```

Result: **49 tests passed, 0 failed, 0 skipped**. This includes discovery,
resource/transport behavior, complete packaged skill-file preservation and the
reporter regression. Normal commit/pre-push gates remain mandatory; the PR
records their results against its exact head.

The reporter test previously used a broad `/complete/` regex that matched
the checkout path inside a valid header's `root` field. It now parses JSON
and requires exactly one header record while retaining the prohibition on
captured stdout. This verifies the actual event contract independently of
checkout naming.

## Rendered source previews

[Reproducible Chromium previews](../showcase/commander-mcp-apps/README.md)
exercise both actual source resources at 960×620 and 390×844, with synthetic
tool data, light/dark host themes and safe-area insets. All four cases verify
initialization, the exact read-only refresh call, visible controls, bounded
horizontal layout, dynamic inset resize, teardown acknowledgement, hidden
snapshots and absence of page errors or resource requests.

The screenshots are source previews in an isolated host fixture. They do not
establish real ChatGPT host acceptance or a live authenticated connection.
Their receipt records exact source-file SHA-256 values and browser version.

## Security and external effects

The views introduce no new network requests, credentials, authentication modes,
MCP tools, provider provisioning or installed services. They accept only their
parent frame and call only their fixed read-only tool. Teardown clears request
timers and listeners and hides snapshots; unsupported capabilities do not
enable calls. The CSP permits no external assets or connections. Safe-area
values must be numeric, finite and non-negative before becoming CSS lengths.

The connection skill supplies a source-grounded tool/UI map, permits gateway-only
discovery without an irrelevant workspace selection, and reuses an explicit
target already selected in the same task. OAuth resource identity and issuer
consistency are distinct checks. A timeout without a returned job identity
remains an unknown outcome, not proof of failure or a reason to duplicate an effect.

## Evidence boundary

These are executable source/protocol/package tests and synthetic rendered
previews. They do not prove a deployed release, real ChatGPT consent, device
access, mobile ChatGPT acceptance, revocation or a fleet rollout. No installed
Commander service was modified or restarted.

Primary bridge contract:
https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx
