# Commander Control Center with ChefGroep Auth

The operator web interface is an OAuth **client**. The Commander MCP gateway is
an OAuth **resource server**. They share the existing gateway process, but have
different admissions: a browser client registration does not provision the
resource service credential, enroll a device, or grant a user access.

This guide prepares an integration for review and acceptance. It does not claim
that a client is registered, an issuer is deployed, or a ChatGPT connection works.
The core gateway remains configurable for another identity provider; the
registration helper below targets ChefGroep Auth's specific admin contract.

## Source contract checked on 7 November 2026

Auth `main` was
[`a1f4704aa886cdf422fc672d02818b996126d21f`](https://github.com/GroepOnline/chefgroep-auth/tree/a1f4704aa886cdf422fc672d02818b996126d21f)
and `dev` was
[`2fe7ec6c14f4e672f8052e2b27700434e3a7be08`](https://github.com/GroepOnline/chefgroep-auth/tree/2fe7ec6c14f4e672f8052e2b27700434e3a7be08).
The two revisions have identical resource configuration, client admission,
discovery, and provider options in `src/server/config.ts`,
`client-registration.ts`, `oauth-contract.ts`, and `oauth.ts`. The only
`src/server/app.ts` difference is an unrelated browser-session timestamp read.
These are source observations, not live deployment checks.

| Contract                                             | Authority                                                                                                                                                                                                                                                                  |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Owner registration shape and callback validation     | [Auth directory schema](https://github.com/GroepOnline/chefgroep-auth/blob/2fe7ec6c14f4e672f8052e2b27700434e3a7be08/src/server/directory.ts)                                                                                                                               |
| Client identity, resource and callback admission     | [Auth client registration](https://github.com/GroepOnline/chefgroep-auth/blob/2fe7ec6c14f4e672f8052e2b27700434e3a7be08/src/server/client-registration.ts)                                                                                                                  |
| OAuth metadata and token lifetime                    | [Discovery](https://github.com/GroepOnline/chefgroep-auth/blob/2fe7ec6c14f4e672f8052e2b27700434e3a7be08/src/server/oauth-contract.ts), [provider options](https://github.com/GroepOnline/chefgroep-auth/blob/2fe7ec6c14f4e672f8052e2b27700434e3a7be08/src/server/oauth.ts) |
| Pinned provider refresh rotation and issuer response | [Cloudflare provider v0.10.3](https://github.com/cloudflare/workers-oauth-provider/blob/v0.10.3/src/oauth-provider.ts), blob `251f7145e10265241c50897ea8c70e7361724eac`                                                                                                    |
| Resource authentication and next-call revocation     | [Resource authorization v1](https://github.com/GroepOnline/chefgroep-auth/blob/2fe7ec6c14f4e672f8052e2b27700434e3a7be08/docs/contracts/resource-authorization-v1.md)                                                                                                       |
| Human onboarding and owner admission                 | [MCP integration guide](https://github.com/GroepOnline/chefgroep-auth/blob/2fe7ec6c14f4e672f8052e2b27700434e3a7be08/docs/operations/mcp-onboarding.md)                                                                                                                     |
| Central account and connection pages                 | [Auth web routes](https://github.com/GroepOnline/chefgroep-auth/blob/2fe7ec6c14f4e672f8052e2b27700434e3a7be08/web/App.tsx)                                                                                                                                                 |

## 1. Prepare the exact registration

From a verified Commander source root:

```sh
node scripts/operator-auth-registration.mjs \
  --origin https://commander-dev.chefgroep.online \
  --issuer https://chefgroep-auth-development.divine-salad-6a18.workers.dev \
  --resource https://commander-dev.chefgroep.online/mcp \
  --client-id https://commander-dev.chefgroep.online/oauth/client.json \
  --environment development
```

This example deliberately uses the issuer advertised by the observed live
development gateway on 7 November 2026. Confirm that issuer's health and
metadata before admitting a client there; the example is not a successful
runtime receipt. Select a different issuer explicitly only after its matching
resource configuration, client registry and service credential are ready.

The command writes one JSON plan to stdout. It performs no network requests,
file writes, registration, deployment or credential operations. All five inputs
are explicit. It refuses duplicate flags, noncanonical URLs, credentials in
URLs, HTTP, queries, fragments and the reserved ChatGPT/Codex/Status client IDs.
Its validation is syntactic; the operator must verify the live Auth resource
catalog and environment independently.

`registration.body` is the exact body for the owner's
`POST {issuer}/v1/admin/clients`. It contains `clientId`, `clientName`,
`kind: "interactive"`, the exact `/app/callback` URL, the resource URL,
`metadataUrl`, an `mcpProfile` and a reason. The profile permits only
`commander:read`, which the current operator interface needs. Execution through
MCP remains separately scoped and subject to device policy.

Do not add `grant_types`, `client_secret`, `enabled` or a status field to the
registration body: Auth validates a strict schema. The descriptive
`client_metadata` section belongs to the client metadata contract, not this
admin API. The public browser client uses no OAuth client secret.

Auth advertises `client_id_metadata_document_supported: false`. A URL-shaped
client ID and `/oauth/client.json` do **not** register the client. Auth never
fetches that document; names and exact callbacks come from its owner registry.
The published metadata describes authorization code and refresh token support.

## 2. Admit the resource and client

Read the deployed Auth `/healthz`, discovery and resource catalog before making
changes. Development source configures issuer `https://auth-dev.chefgroep.online`
and audience `https://commander-dev.chefgroep.online/mcp`. The Workers address
and canonical hostname are not interchangeable issuers.

Read-only rollout inspection on 7 November 2026 found a concrete source/runtime
mismatch: `commander-dev.chefgroep.online/healthz` returned healthy HTTP 200, but
its protected-resource metadata advertised
`https://chefgroep-auth-development.divine-salad-6a18.workers.dev`. Discovery at
`https://auth-dev.chefgroep.online/.well-known/oauth-authorization-server`
returned a proxy HTTP 503 connection error, not an Auth application response.
Authorized Cloudflare inspection confirmed no DNS record, Worker custom domain
or matching Worker route for that hostname. The deployed Worker still sets
`AUTH_ORIGIN` to its Workers URL, despite the development source declaring the
canonical custom domain and origin. Its active version was
`df394823-d0a5-4ebc-b1b3-a02ebbb41809`, with `AUTH_RELEASE` equal to
`6b018c109a15b927f56aeec2b2319edeb0befeef`.

The deployed Worker rejects requests whose origin differs from `AUTH_ORIGIN`.
Attaching a custom domain alone would therefore cause a 421. A canonical-origin
migration must coordinate the domain, Worker origin, upstream IdP callback,
Commander issuer and admitted browser client, followed by fresh consent.
These observations are not evidence that writes or that migration were applied.

The deployed Commander `/oauth/client.json` also still
advertised only `authorization_code`. Gateway health therefore does not prove
canonical Auth discovery or deployment of the new browser refresh contract.
Do not rewrite a live issuer to match source while that discovery failure is
unresolved. Prepare and verify one consistent issuer/resource/client/service-key
set, and treat any migration as an explicit deployment operation.

For production, Auth's current configuration requires internal issuer
`https://auth.chefgroep.online` and, if Commander is enabled, exact audience
`https://commander.chefgroep.online/mcp`. The existing production target must
still be checked for `COMMANDER_RESOURCE_URL`: the integration guide records
Status in the production catalog and Commander in development. A source-level
allowance for Commander is not evidence it is configured in production.

An internal Auth **owner** registers clients using their own browser session
and the `X-CSRF-Token` header. Operators may read the inventory; bearer tokens
cannot mutate the admin registry. Use the existing Auth administration surface,
read `GET /v1/admin/clients` first, and compare the exact stored entry. A
`409 client_exists` means inspect the existing registration; do not create a
second client or assume a match. Human login and consent remain human actions.

Registration creates no resource, membership, device permission, or user grant.
The `ownerRepo` field records declared provenance, not verified repository
ownership. A disabled client fails closed; the current API has no documented
reenable operation.

### Internal read-only pilot: preflight and acceptance

After the ingress owner records the approved origin, immutable release and rollback target, run this from outside the ingress:

```sh
npm run verify:remote-mcp -- --internal-read-discovery
```

This credential-free preflight pins `https://commander.chefgroep.online/mcp` to `https://auth.chefgroep.online`. It checks gateway identity, both protected-resource metadata endpoints, internal authorization and token endpoints, advertised `commander:read`, PKCE and anonymous denial. It makes no client registration and accepts no token file. A pass establishes discovery, not a read grant or production deployment. The existing dev command and route are unchanged.

For client acceptance, open the **existing** private Commander app in its intended ChatGPT workspace. Copy its exact redirect URI from that app’s admin page; neither the MCP URL nor a guessed callback is a browser setup link. With a read-only pilot user, complete consent on the internal issuer, initialize and list tools, select one admitted device and make one read-only call. Revoke that grant, then verify the same read is denied. Record the app ID, issuer, audience, returned scope, release identity and result, never tokens or authorization codes.

If the pilot fails, stop new enrollment. Restore only the approved stable ingress/app configuration from its recorded preimage, revoke the pilot grant and recheck anonymous denial. Keep the existing dev hostname, route, clients and grants untouched.

## 3. Configure the gateway

The plan's `commander_env` contains only nonsecret values:

| Setting                                  | Required relationship                                 |
| ---------------------------------------- | ----------------------------------------------------- |
| `COMMANDER_APP_DOMAIN`                   | Trusted external HTTPS browser origin                 |
| `COMMANDER_WEB_CLIENT_ID`                | Exact owner-admitted browser client identifier        |
| `COMMANDER_OAUTH_RESOURCE`               | Exact Auth `COMMANDER_RESOURCE_URL`, including `/mcp` |
| `COMMANDER_OAUTH_AUTHORIZATION_SERVER`   | Exact Auth issuer origin                              |
| `COMMANDER_OAUTH_TOKEN_URL`              | `{issuer}/oauth/token`                                |
| `COMMANDER_OAUTH_INTROSPECTION_URL`      | `{issuer}/v1/introspect`                              |
| `COMMANDER_OAUTH_PLANE`                  | `internal` for the Commander resource                 |
| `COMMANDER_OAUTH_INTROSPECTION_CACHE_MS` | `0`, so a prior allow never masks revocation          |
| `COMMANDER_WEB_ACCOUNT_URL`              | `{issuer}/account`                                    |
| `COMMANDER_WEB_CONNECTIONS_URL`          | `{issuer}/connections`                                |
| `COMMANDER_IDENTITY_PROVIDER_LABEL`      | `ChefGroep Auth` for this deployment                  |

Set `COMMANDER_APP_DOMAIN` for every external browser deployment, including a
gateway reached through a loopback reverse proxy. Its exact HTTPS origin is
trusted independently of the proxy's HTTP transport; forwarded headers cannot
select another browser origin. Without this setting, login and session routes
accept only a loopback origin on a loopback gateway bind with a loopback socket
peer when one is available. A tailnet address or a spoofed loopback Host is
rejected with 421 before cookies, token exchange or private reads. This browser
restriction does not change authenticated MCP transport over the tailnet.

Provision the resource-service credential separately through the existing
secret authority. Auth's `SERVICE_KEY_COMMANDER` binding takes precedence over
the legacy `SERVICE_KEYS.commander` entry, must contain at least 32 characters,
and applies only to Commander. Commander reads the corresponding value from
the private file named by `COMMANDER_OAUTH_SERVICE_TOKEN_FILE`. Neither this
file path nor its value is guessed by the generator. Do not put a credential
in source, a URL, browser JavaScript, an App manifest, or a review receipt.

Introspection uses a service bearer with JSON `{ "token": ..., "resource": ... }`.
It must not forward browser `Cookie` or `Origin` headers. The human access token
is the subject of introspection, not the service authentication credential.
An active reply carries `sub`, `plane`, `scope`, `aud` and Unix-seconds `exp`;
it does not carry `connectionId`. Require the exact audience and plane, a live
expiry and all scopes on every protected action, including calls within an
already initialized MCP session. Auth's `503` is unavailable authorization,
not an allow and not proof of a revoked account. No offline fallback is valid
for the next-call revocation contract.

## 4. Browser session, refresh and logout

The browser flow uses authorization code with PKCE S256. The gateway retains
the verifier and binds single-use state to the initiating browser. The callback
must reject missing, duplicate or mismatched `state` and `iss` before exchanging
a code. Auth advertises issuer-bearing responses; `iss` must equal the configured
issuer, including on a consent denial. The gateway never impersonates ChatGPT.

Each gateway process admits at most 512 pending login transactions, with a
ten-minute expiry. When that capacity is occupied, new login attempts receive
HTTP 429 until transactions complete or expire. This bound limits resource use;
it is not a per-person abuse control. Configure admission and abuse protection
for the deployment's trusted ingress while retaining the process bound.

Both authorization and token exchange carry exactly one `client_id` and one
`resource`. Code exchange also carries the registered `redirect_uri`, code and
verifier. Refresh uses `grant_type=refresh_token`, the current refresh token,
`client_id` and `resource`; it **omits** `redirect_uri` and the consumed code and
verifier. The provider's access-token lifetime is 300 seconds and refresh-token
lifetime is 30 days. The pinned provider emits a new `refresh_token` on every
successful refresh. Its own previous-token retry grace is further restricted
by Auth's single-use exchange-key check. Serialize concurrent refresh attempts,
retain the newly returned refresh token, and never retry a failed exchange
with a potentially consumed token. Auth consumes its replay guard before the
provider finishes the separate grant writes, so even an explicit HTTP 503
requires a fresh login. Temporary introspection failure after a successful
rotation preserves the new response for validation without another exchange.

Keep access/refresh tokens in the gateway session, with only an opaque
`HttpOnly; Secure; SameSite=Lax` session cookie in the browser. Refresh does not
replace per-action authorization, enlarge scope, change identity or extend the
gateway's absolute browser-session bound. A gateway restart discards the
in-memory session and requires a new login; it does not recreate a grant.
Only admitted HTTP loopback development omits `Secure`; public HTTPS cookies
also use the `__Host-` prefix. `SameSite=Lax` permits the top-level OAuth return
while browser-bound state and the logout CSRF check protect their respective
session transitions.

Commander logout removes the local gateway session and cookie. It does not
claim to log the person out of Auth or revoke their other connections. Auth's
`POST /v1/logout` is its own browser/CSRF endpoint, and Auth publishes no
`end_session_endpoint`. Use `/account`, `/connections`, `/sessions` and
`/security` on the configured issuer to manage central identity and sessions.

## 5. Acceptance before declaring the integration complete

1. Record Commander source/release identity, Auth deployed revision, environment,
   issuer, audience and the sanitized owner-registry readback.
2. Verify anonymous `/mcp` denies access with protected-resource metadata that
   describes this exact resource. Verify discovery names the expected issuer,
   PKCE S256, the supported scopes and pre-registration behavior.
3. Complete real browser login and human consent. Check the return to `/app`,
   account/connections navigation, browser-bound state, exact `iss`, and the
   absence of tokens or codes in rendered pages, storage and diagnostics.
4. Keep the operator session open across a real 300-second token expiry. Verify
   one successful refresh for concurrent requests, same identity, updated
   backend token, no scope escalation, and a usable snapshot afterward.
5. Deny consent and test missing/wrong/duplicate callback parameters. Confirm
   rejection happens before token exchange and that a retry starts a new login.
6. Revoke the Commander connection in Auth. The next browser snapshot and next
   protected MCP action must deny. Separately test wrong audience, wrong plane,
   missing read/execute scope, denied device access and unavailable Auth.
7. Exercise the intended ChatGPT App with real OAuth, `initialize`, `tools/list`
   and an authorized read-only tool call. Then verify next-call denial after
   revoke. A successful login alone does not prove action discovery.
8. Verify local logout and gateway restart require a fresh local session. Record
   mobile navigation, keyboard use, empty/error states, and exact release/digest
   alongside the sanitized outcomes. Keep source tests and live evidence distinct.

These checks do not authorize a fleet migration, credential replacement, release
or production deployment. Apply the existing release and rollout gates to the
concrete reviewed candidate.
