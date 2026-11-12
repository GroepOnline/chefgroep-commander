# Spec: repair Commander session/auth, ship v0.3.9 and add the operator website with ChefGroep Auth

- Date: 2026-11-10
- Base: `origin/main` `589fe9b034df8d394260486983341bad186e18bb` (#525)
- Status: approved plan, not yet implemented. This document is the contract for the
  follow-up PRs; it is not evidence that any step below has happened.
- Related: #217 (Definition of Done), #520 (follow-up plan, GA-03..06), #525 (OAuth
  session recovery tests), #249 (publisher `tar openat2 ENOSYS`), #188 (canary).

## 1. Problem and cause

Symptom: MCP clients (ChatGPT connector, opencode, Droid) and the operator web fall back
to `unknown session` / `missing Mcp-Session-Id`, or lose their login, after a deploy or
restart. Reconnecting does not recover reliably.

Causes, with the code evidence at the base commit:

1. **Sessions live only in memory.** `mcpSessions` is a `Map` in
   `packages/gateway/src/server.mjs` (declared at line 984, written at line 2305) with no
   TTL and no persistence. A restart or deploy drops every session.
2. **The unknown-session response does not fully follow the MCP spec.**
   `resolveOwnedSession()` (line 2206) already returns HTTP **404** for an unknown
   `Mcp-Session-Id` and **400** when the header is missing, which matches MCP
   Streamable HTTP. The body is a plain
   `{"error":"unknown session"}` object rather than a JSON-RPC error, and the response
   has no `Cache-Control: no-store`. Whether each real client (opencode, ChatGPT
   connector, Droid, MCP Inspector) re-runs `initialize` on that response is unverified.
3. **No TTL and no cap** (GA-03..06 in #520). Sessions grow without bound, and a session
   outlives the token that created it.
4. **Issuer drift.** On 7 November the runtime used
   `chefgroep-auth-development…workers.dev` while the source used
   `auth-dev.chefgroep.online`. The `iss` check and the JWKS lookup then fail.
5. **Refresh tokens are single-use and rotating.** Two tabs or two parallel refreshes
   make the second one fail, which forces a new login.
6. **Introspection is not live.** An introspection outage returns 503 (#525), and
   clients treat that as a hard failure.

```mermaid
sequenceDiagram
  participant C as Client
  participant G as Gateway
  participant A as ChefGroep Auth
  C->>G: POST /mcp (Mcp-Session-Id)
  G-->>C: 404 unknown session (after restart)
  C->>G: initialize + Bearer
  G->>A: JWKS / introspect (iss check)
  A-->>G: ok
  G-->>C: new Mcp-Session-Id
```

## 2. Fixes (code)

### F1 Session lifecycle

Location: `packages/gateway/src/server.mjs`, with the session table extracted into its own
module `packages/gateway/src/mcp-sessions.mjs`.

- The gateway expires a session after 30 minutes idle (default,
  `COMMANDER_MCP_SESSION_IDLE_MS`), enforces an absolute maximum age of 24 hours, and
  caps the number of sessions. When the cap is reached the gateway evicts the least
  recently used idle session. If no session can be evicted, a new `initialize` gets
  **503** with `Retry-After`.
- The gateway binds each session to the authenticated identity and the token `exp`. A
  request with a newer token for the same subject is accepted and refreshes the bound
  `exp`. A different subject keeps getting **403** (existing behavior).
- An unknown or expired session always gets **HTTP 404** with a JSON-RPC error body and
  `Cache-Control: no-store`. A missing header on a non-`initialize` request stays 400.
  The tests check each client against this behavior (see Tests).
- Graceful shutdown: on `SIGTERM` the gateway stops accepting new `initialize`
  requests, closes SSE streams cleanly and waits for a bounded drain period.
- The gateway keeps **no** session state on disk. It stays stateless
  (`docs/ARCHITECTURE.md`); recovery is a client re-`initialize`. ADR-0029 records this
  decision: `docs/adr/ADR-0029-mcp-session-lifecycle.md`.

### F2 Issuer and config fail closed

- At startup the gateway fetches the authorization-server discovery metadata and
  requires `issuer` to equal `COMMANDER_OAUTH_AUTHORIZATION_SERVER`. On a mismatch it
  refuses to start with an error that names both values.
- `scripts/operator-auth-registration.mjs` and the deploy configuration use only the
  canonical issuers `https://auth-dev.chefgroep.online` and
  `https://auth.chefgroep.online`.

### F3 Refresh serialization (operator web)

- One refresh at a time per cookie session: a mutex plus a short-lived cache of the
  result. A parallel request waits for the in-flight refresh. A new login happens only
  when the refresh fails, and that login preserves the return URL.

### F4 Introspection outage

- An introspection outage returns 503. The `Retry-After` header on that 503 is a new
  requirement of this work: today no 503 path (`server.mjs`, `oauth.mjs`,
  `web-app.mjs`) sets it, so the fix must add it rather than assume it exists.
  ADR-0029 records the optional positive-introspection cache: at most 30 seconds,
  configurable, off by default in production.

### Tests (negative and positive)

New file `tests/gateway/mcp-session-lifecycle.test.mjs`:

- idle TTL expiry returns 404, then a re-`initialize` succeeds;
- restart simulation (new gateway instance, old session id) returns 404 and recovers;
- cap reached: LRU eviction, and 503 with `Retry-After` when nothing can be evicted;
- token rotation for the same subject is accepted; a different subject gets 403;
- issuer mismatch refuses boot;
- parallel refresh produces exactly one upstream refresh call (operator web, in
  `tests/app`).

A client end-to-end test runs opencode and the MCP Inspector against the loopback
gateway, driven by `.cursor/skills/verify-chefgroep-commander` (mcp-session flow).

## 3. Agent readiness

These checks must pass on the exact head:

- `node scripts/generate-agent-graph.mjs --check` (#252)
- `node scripts/check-version-sync.mjs` (#261)
- `npm run lint`
- `scripts/check-release-readiness.sh` and `tests/ci/release-readiness.test.mjs`
- `npm run doctor:cloud-agent`

The change fixes each open CI failure class or marks it non-blocking: #526 (minimum Node
in node-compat), #500 (pinned `gh` install), #251, #253, #254, #255, #256, #257, CodeQL
#229 (the critical finding must be closed), #357, #358, #276, #277. Every failure class
that recurs twice gets a solution under `.compound-engineering/artifacts/solutions/`
(`problem_type: ci-failure`).

## 4. PR landing order

For every PR: take a live latch (`state`, `headRefName`, head OID), then require
`merge-gate` SUCCESS plus a substantive review of the same SHA.

1. **#524** integrate/scan-fixes (CLEAN, bundles #508 to #517)
2. **#522** deploy-ci-batch (secret leak in export-state, runner token in argv)
3. **#521** service-scope fail closed, after rebase
4. **#516** CI admission from base, after rebase
5. **#523** scan mediums in jobs/files/ingress, after rebase
6. **#515** mcp-compat `set_config_value`, **#517** golden test, **#518** scan report,
   **#520** follow-up plan
7. Close **#508, #509, #510, #512, #513, #514** as superseded by #524 after a diff
   check shows that all of their content landed. Point to the matching commits in
   #524.
8. New PR for **F1 to F4** (session/auth fix), after steps 1 to 5.

P1 design debt from #520 (path-guard realpath, egress interception, SPACE reconcile,
target lifecycle) does not block this release and becomes a v0.4.0 milestone.

## 5. Release and deploy v0.3.9

1. Confirm the version SSOT, `CHANGELOG.md` and `docs/RELEASE.md`. At the base commit
   `package.json` already reads `0.3.9`, tags `v0.3.7` and `v0.3.8` exist, and the newest
   GitHub Release is `v0.3.6`. Check the missing v0.3.7/v0.3.8 releases against #249
   before tagging v0.3.9, so the release notes do not skip unpublished changes.
2. **Fix #249 first**: the publisher runner fails with `tar openat2 ENOSYS`. This needs a
   runner/container image whose kernel or tar supports `openat2`, or a tar fallback flag.
   The regression test goes in `tests/ci/bc-publisher-routing.test.mjs`.
3. Create the annotated tag `v0.3.9` on the release merge commit and push it. The tag
   push starts no build. After the tag exists, dispatch `release-artifact.yml` from
   `main` with `release_tag=v0.3.9`. The trusted publisher runs only through that
   dispatch and creates the GitHub Release with provenance/attestation (#257) and
   artifact smoke (#253).
4. **Deploy**: canary on one device first (#188). Checks: `/healthz`, an MCP
   `initialize` → `tools/list` → tool call with a real OAuth token from auth-dev, and
   the restart test (deploy during an open session; the client recovers through
   re-`initialize`), and the running release check: activate the release, restart the
   process, then confirm that `/healthz` returns `release.version` and `release.source_sha`
   for the intended release. Installed files and the running process are separate
   observations, so a healthy old process can pass every other check; only the release
   identity proves the running release.
5. **Rollback**: the previous release stays installed in its XDG location. Rolling back
   is one command, documented in the runbook. Triggers: health check fails, 5xx rate
   rises, or the auth end-to-end check fails.
6. Then roll out to the fleet, record SHA-scoped evidence in `docs/audit/`, and sync
   Notion.

## 6. Website (operator web) with ChefGroep Auth

Scope: `packages/operator-web` (Control Center, #217 P2), served by the gateway on
`commander-dev.chefgroep.online`, then production.

- **Auth**: an OAuth client registered at ChefGroep Auth (owner registry
  `POST /v1/admin/clients`), PKCE S256, `state` plus `iss` check, an `HttpOnly`
  `Secure` `SameSite=Lax` cookie, and refresh serialization (F3). Logout revokes the
  refresh token. "Account" and "Verbindingen" link to `WEB_ACCOUNT_URL` /
  `WEB_CONNECTIONS_URL`.
- **Pages** (Dutch UI): Overzicht (real runtime status from the snapshot, no
  placeholders), Apparaten, Toegang (scopes read/execute, active sessions with revoke),
  and Verbinden (ChatGPT, Claude, Cursor, Codex, opencode, with copyable config and a
  live "test verbinding" button).
- **Quality rules**: no marketing copy, no stock images, and no empty states that
  pretend there is data. Every displayed value comes from an API. The UI meets WCAG AA,
  works from the keyboard and shows visible focus. No external fonts, CDNs or analytics
  (hard boundary). The CSP does not allow `unsafe-inline`. Load time stays under 1 second
  on loopback.
- **Tests**: unit tests for the pages in `tests/app`, and a browser end-to-end run
  (login via auth-dev → Overzicht → test connection → logout) with screenshots as
  evidence.
- **ChefGroep Auth side** (repository `chefgroep-auth`): the client registration lives
  in seed or config, the issuer is canonical, and the release is at least v0.2.4 and
  recorded as `production_accepted` before the production cutover. Open PRs there
  (#419, #407, #397, #386, #378, #369, #354, #351, #350, #343) are included only when
  they touch issuer, JWKS or clients; that triage is a separate step.

## 7. Acceptance (Definition of Done, per #217)

- [ ] Every PR from §4 merged or closed, with `merge-gate` passing on the exact head.
- [ ] A deploy or restart during an open session: opencode, ChatGPT and Droid recover
      without manual action (evidence: log plus transcript).
- [ ] Negative tests: expired session gives 404, a different subject gives 403, issuer
      mismatch refuses boot, introspection down gives 503.
- [ ] v0.3.9 published through the trusted publisher, with provenance, a canary and a
      rehearsed rollback.
- [ ] The website logs in through ChefGroep Auth (real authorization-code flow) and the
      end-to-end run passes on the target. A 200 from the website alone is not
      acceptance.
- [ ] The docs, ADR, wiki and Notion entries are updated, and the agent graph and version
      sync checks pass.

## Out of scope

Durable session storage in the gateway, Computer CUA (#215), sandboxes, the public demo,
and the direct ChatGPT App (#55/#191). These belong to later milestones.

## Execution and approvals

1. This spec file and its docs PR.
2. Land the PRs in the §4 order.
3. Open the F1 to F4 PR.
4. Fix #249 and run the release.
5. Build the website.

Merges, pushes to `main`, deploys and Notion writes happen only after explicit operator
approval for each step.
