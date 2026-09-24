---
title: MCP clients configure themselves and sign in through ChefGroep Auth
date: 2026-09-24
artifact_contract: ce-unified-plan/v1
artifact_readiness: implementation-ready
product_contract_source: ce-plan-bootstrap
execution: code
---

# MCP clients configure themselves and sign in through ChefGroep Auth

## Goal Capsule

People connect an MCP from their own client. The client is not pre-filled with a ChefGroep URL. On a public connection the client is sent to ChefGroep Auth, the same way other MCP clients do OAuth. A tailnet listener is only a different route: it starts when a bearer token or the Auth issuer is configured, and every MCP call on it authenticates. Servers stop being reachable only on `127.0.0.1`.

Authority: the 2026-09-24 operator instruction, then the Auth Access Plane decision that `GroepOnline/chefgroep-auth` owns identity. Commander and the operator hub stay adapters.

Stop if a change would publish machine execution on a non-loopback interface without a configured bearer token or the ChefGroep Auth issuer. A tailnet address is not that configuration.

## Product Contract

### Requirements

- R1. A public MCP connect flow uses OAuth through the existing ChefGroep Auth authorization server. Do not invent a second API-key product. OCX keeps the key it already has.
- R2. The person or client supplies the MCP endpoint. Docs and defaults do not hardcode `*.chefgroep.online` as the only way to connect.
- R3. Fleet-internal callers reach MCP on the tailnet address. That address is transport. The listener starts only when a non-empty bearer token or the Auth issuer is configured, and every `/mcp` call authenticates.
- R4. MCP HTTP listeners are not loopback-only. Fleet bind is the tailnet address. Public traffic still arrives through the existing tunnel, which then hits that listener.
- R5. Repos, Notion, and the operator docs match this behavior.
- R6. Stray branches and worktrees on the touched repos that are not on main and have no PR get a PR. Open PRs on those repos get the fixes they need to be mergeable.

### Actors

- A person connecting Cursor, ChatGPT, or another MCP client.
- A fleet process on the tailnet.
- ChefGroep Auth, already the OAuth server for connector clients.

### Flows

- F1. Public. The client opens the MCP URL the person configured. The server returns protected-resource metadata whose authorization server is ChefGroep Auth. The client completes OAuth there. No ChefGroep URL is baked into the client.
- F2. Fleet. A caller opens the tailnet address. Without a bearer or OAuth credential the server returns 401. With a configured credential the call proceeds.
- F3. OCX. Unchanged API key. It is not the pattern for the other MCPs.

### Acceptance examples

- AE1. `GET /.well-known/oauth-protected-resource` on the commander gateway names the configured Auth issuer and does not contain a hardcoded production hostname.
- AE2. A request to the tailnet bind without a credential is 401 and creates no session. The same request with a valid bearer succeeds. A wrong bearer is 401.
- AE3. Operator hub is a separate repository. The commander rule above is the one this plan now requires there too: tailnet reachability is not a credential.
- AE4. Docs say the operator pastes their own MCP URL and signs in at ChefGroep Auth.

### Scope

In: `packages/gateway` bind and protected-resource metadata, operator-hub bridge bind, docs in those repos, Notion page update, PR hygiene on the touched repos.

Out: a new ChefAuth API-key product, OCX key changes, Utrecht Data OS, opening port 18791 on `0.0.0.0`.

## Planning Contract

### Key decisions

- KTD1. Use the OAuth server already in `chefgroep-auth`. Rejected a new MCP API key, because the operator said that key is not known to exist and OCX already has its own.
- KTD2. Tailnet reachability is not authentication. A non-loopback listener fails closed unless a non-empty bearer token or the Auth issuer is configured. Rejected "a tailnet source address is an identity", because every tailnet peer would then share execution authority. The earlier "fleet callers skip auth" decision is withdrawn.
- KTD3. Do not bind `0.0.0.0`. Rejected that, because it would publish execution on every interface. The tailnet address plus the existing tunnel is the external path.
- KTD4. Do not hardcode `operators-chatgpt.chefgroep.online` or `commander-mcp.chefgroep.online` in client samples. Those hostnames can exist as deployment ingress. The product contract is the URL the client was given.

### Technical design

Commander gateway reads `COMMANDER_FLEET_HOST` (tailnet address). Loopback stays up for the tunnel. When the fleet host is set, the gateway also listens on that address, and only if a non-empty bearer token or `COMMANDER_OAUTH_AUTHORIZATION_SERVER` is configured. Protected-resource metadata uses that issuer when it is set. Missing OAuth config does not invent an issuer. A configured issuer advertises the authorization server; request verification still requires the bearer or the OAuth authenticator.

Operator hub bridge already refuses non-loopback unless `CHEFGROEP_MCP_ALLOW_PUBLIC=1`. Add `CHEFGROEP_MCP_FLEET_HOST` with the same tailnet rule, and advertise the Auth issuer from `CHEFGROEP_AUTH_ISSUER` when set.

Deployment on bc-scan-arm and bc-scan-2 sets the fleet host to that host's tailnet address. Public hostnames stay on the tunnels already created. No new hostname is required for this change.

### Assumptions

- A1. ChefGroep Auth's existing OAuth authorization endpoint can be the MCP authorization server without a new client-registration product in this change. Dynamic client registration, if missing, is deferred.
- A2. Tailnet ACL already allows fleet callers to the new listen ports, or the listen address is the tailnet IP on the same host the tunnel uses.

### Sequencing

U1 commander bind and metadata, then U2 operator hub, then U3 docs and Notion. U4 PR hygiene can run beside U1-U3.

## Implementation Units

### U1. Commander fleet bind and Auth metadata

Files: `packages/gateway/src/cli.mjs`, `packages/gateway/src/server.mjs`, `packages/gateway/src/auth.mjs`, `tests/gateway/fleet-bind-auth.test.mjs`, `tests/gateway/streamable-http.test.mjs`.

The gateway listens on loopback, and on `COMMANDER_FLEET_HOST` when that tailnet address is set. A public-interface bind still fails. A non-loopback listener starts only when a non-empty bearer token or `COMMANDER_OAUTH_AUTHORIZATION_SERVER` is configured. On that listener every `/mcp` method authenticates. When the issuer is set, `GET /.well-known/oauth-protected-resource` returns that issuer and the resource URL from the request host, not a hardcoded ChefGroep hostname.

Tests: a tailnet host without authentication refuses to start; an empty or whitespace token file does too; unauthenticated POST, GET, and DELETE `/mcp` return 401 with no session; a valid bearer succeeds; a wrong bearer returns 401; loopback without a token still works. `0.0.0.0` stays rejected. Metadata echoes the configured issuer and omits any `chefgroep.online` literal when the issuer env is a test value. HTTP tests bind `127.0.0.1` only and simulate a non-loopback listener through bind classification.

### U2. Operator hub fleet bind

Files: `bridge/src/chefgroep_operator_bridge/server.py` in `chefgroep-chatgpt-operators`, plus a unit test next to the existing bridge tests.

Same rule as U1. `CHEFGROEP_MCP_FLEET_HOST` may be a tailnet address. `0.0.0.0` still needs the explicit public override and tests show the override is not the fleet path.

### U3. Docs and Notion

Files: `docs/adr/ADR-0007-multiple-ingress-adapters.md` addendum paragraph, operator-hub `deploy/operator-hub/README.md`. Notion: the Auth Access Plane page, a short correction that MCP connect is client-configured OAuth, not a fixed hostname.

### U4. PR hygiene

On `chefgroep-commander`, `chefgroep-auth`, and `chefgroep-chatgpt-operators`: list worktrees and branches that are not main and have no open PR. Open PRs for those that contain unique commits. Fix failing checks that are in scope. Do not force-push.

## Verification Contract

- Commander: `node --test tests/gateway/fleet-bind-auth.test.mjs tests/gateway/streamable-http.test.mjs` from the commander repo.
- Operator hub: the new bridge test via `uv run pytest` or the repo's existing test command in `bridge/`.
- Live: `POST /mcp` without credentials stays 401 on the public URLs and on the tailnet fleet bind. A request with the configured bearer succeeds. `/healthz` stays reachable and does not return the token or issuer.

## Definition of Done

- U1 and U2 tests pass.
- Public MCP URLs still answer, and fleet binds are not loopback.
- Docs no longer tell the operator to paste one ChefGroep URL as the only client setup.
- Touched repos have no silent local branch that should have been a PR.
- No new API-key product was added.
