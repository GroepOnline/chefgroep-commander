# Commander MCP Apps lifecycle regression evidence

## Scope

Baseline: `37fc7596042e43b03985404ba711a4595050fd07` (source version 0.3.10).
Changed runtime: the two self-contained HTML resources in `packages/gateway/ui`.
The gateway's device routing, policy, OAuth configuration and public tool names
are unchanged. Both views keep their existing `ui://` resource identities.

## Reproduction

`tests/gateway/app-bridge-lifecycle.test.mjs` contains behavioral fixtures for
both views. Copy that test to a fresh temporary tree with each baseline HTML
file materialized by `git show BASELINE:packages/gateway/ui/NAME.html`, preserving
relative paths. Running `node --test --test-reporter spec` on that test yielded
**15 tests, 0 pass, 15 fail, 0 skipped** on the baseline widgets.

The same 15 tests pass against the changed widgets. They exercise host-capability
absence/malformed values, independent JSON-RPC request IDs, teardown during both
initialization and refresh, late replies, pagehide cleanup, unknown protocol,
mobile safe-area values, and malformed workspace refresh responses.

The canonical focused verification command was executed on Node 22.23.5:

```sh
node scripts/local-verify.mjs \
  tests/gateway/app-widget.test.mjs \
  tests/gateway/gemini-agy-compat.test.mjs \
  tests/gateway/app-bridge-lifecycle.test.mjs \
  tests/gateway/app-package.test.mjs
```

Result: **36 tests passed, 0 failed, 0 skipped**. This includes the existing
MCP discovery/resource/transport tests and package support-file preservation.
`node scripts/check-version-sync.mjs` and the regenerated agent graph check
also passed. Normal repository commit and pre-push gates remain mandatory;
the PR records their results against its exact head.

## Security and external effects

No new network requests, credentials, authentication modes, MCP tools, provider
provisioning or installed services are introduced. The views still accept only
their parent frame and call only their fixed read-only tool. Teardown clears
request timers and hides snapshots; unsupported capabilities do not enable calls.
The CSP still permits no external assets or connections. Safe-area values are
numeric, finite and non-negative before becoming CSS lengths.

The existing connection skill now supplies a complete source-grounded tool/UI
map and reuses an explicit target already selected in the same task. Existing
registered app identity and authentication remain authoritative.

## Evidence boundary

These are executable source/protocol/package tests. They do not prove a deployed
release, real ChatGPT consent, device access, mobile visual rendering or a fleet
rollout. No installed Commander service was modified or restarted.

Primary bridge contract:
https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx

## Independent review follow-up

Two additional tests reject malformed JSON-RPC responses carrying an error key,
including `error: null` combined with a result. The bridge never treats these as
a successful initialization. The focused set now contains 38 passing tests.

The full pre-push run exposed a pre-existing reporter-test false positive:
its broad `/complete/` regex matched that word in the checkout path inside the
valid header's `root` field. The assertion now parses JSON and requires exactly
one `header` record while retaining the prohibition on captured stdout. This
checks the intended complete-event invariant independently of checkout naming.
The failed broad run was stopped to correct that known defect; it is not green
evidence. The normal pre-push gate is rerun for the corrected head.
