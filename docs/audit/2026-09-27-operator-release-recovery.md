# Operator and release recovery evidence

Base: `9690c95c92d9440b966a0ff302b5ae995c923945`; recovery issue #136.

## Actual missing behavior

The old `droid/commander-component-web` connect assets are superseded by the
component operator surface on main. They were not restored.

A real Chromium browser exposed a current logout regression at both 1280x900 and
390x844: the `no-referrer` policy caused the same-origin POST form to send
`Origin: null`, and the CSRF origin check correctly rejected it with 403. The
fix uses `Referrer-Policy: same-origin`, retaining suppression of external
referrers while permitting the same-origin form. The origin/CSRF checks remain
strict; an attacker origin with a valid CSRF token is still denied without
invalidating the session.

The two browser lifecycle regressions now pass with real DOM rendering, cookies,
module loading and HTTP against a temporary loopback gateway. They exercise PKCE
login, desktop/mobile overflow and visible controls, failed refresh/stale state,
recovery, account switching with old identity cleared, real form logout, relogin
and revoke/401 clearing. They assert that no fixture credentials enter HTML and
that no JavaScript page errors occur. The OAuth provider and token/introspection
responses are fixtures: real issuer consent, production login and real-client
attachment remain unproven.

## Reproduction

`tests/browser/operator-web.test.mjs` uses an explicitly supplied installed
Playwright module and browser executable; it does not auto-download or touch an
existing profile. Run with Node 22.22.1:

```sh
COMMANDER_TEST_PLAYWRIGHT_MODULE=/absolute/path/to/playwright/index.mjs \
COMMANDER_TEST_BROWSER=/absolute/path/to/chrome-headless-shell \
node --test --test-reporter spec tests/browser/operator-web.test.mjs
```

The recovery ran this inside Bubblewrap with private PID/network namespaces,
clean environment, temporary HOME and `/tmp`, read-only source and dependency
mounts. Chromium 151.0.7922.34 (Playwright revision 1234) was provisioned into a
separate temporary test directory. No real browser profile or service secrets were
mounted. Gateway, browser and state are closed/removed by test cleanup.

An early fixture attempted to intercept the external IdP after an HTTP redirect;
that request was not intercepted and failed in the offline namespace. The final
fixture intercepts `/app/login`, calls the real login endpoint through Node,
validates its PKCE redirect, then supplies a synthetic authorization code to the
real callback. It never navigates to an external provider. Initial fixture/sandbox
errors are not product findings.

Related Node suites cover negative CSRF, cross-origin logout, OAuth scope loss,
401/403, identity binding, bounded/redacted snapshot and refresh ordering. Release
fixtures cover tag/version/digest mismatch, monotonic release checks, rollback
selection, update deadlines and fail-closed readiness.

## Published artifact readback, 2026-09-27

Read-only download and hashing verified the existing `v0.2.4` x86_64 artifact:

- Asset: `chefgroep-commander-ac2d6247735c-x86_64-unknown-linux-gnu.tar.gz`.
- SHA-256: `4c7ff193cca0085af3ee2fca031c7b038bf3f7c2c2db9207db17b15f7dee0f36`;
  downloaded bytes match both sidecar and GitHub asset digest.
- Manifest version 0.2.4 matches the bundled `package.json`; schema 2, native target
  `x86_64-unknown-linux-gnu`.
- Peeled tag and manifest source SHA both
  `ac2d6247735c55a68ba5a8f03f2e0337f947a82e`.
- Native binary bytes match manifest SHA-256
  `0ceb50cf798c763d6e7616c3a26b3d22bae1db6b30f8af54cd0c80144202c88b`.
- GitHub reports the tag unsigned. This check does not prove signed provenance.
- No ARM64 artifact is published for this release; current workflow's dual-target
  requirement is not evidence that this old release has both targets.

These are old published bytes, not artifacts of main or the recovery PRs. No
binary was executed or installed. Actual host update/rollback and live service
health remain unproven. No deployment or release mutation was performed.
