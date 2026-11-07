# ADR-0024: Registered browser identity and renewable operator sessions

Status: Accepted
Date: 2026-11-07
Related: ADR-0015, ADR-0020, ADR-0021

## Context

The operator console previously treated the existence of MCP OAuth configuration
as evidence that browser login was configured. It generated a URL-shaped client
id dynamically, while ChefGroep Auth requires explicit owner admission and does
not fetch client metadata to determine policy. Its five-minute access tokens
also made a nominal twelve-hour browser session unusable without renewal.

The public gateway, MCP client grant and human browser session have different
lifecycles. A successful health response or authorization redirect proves none
of the later consent, token, discovery, action and revocation steps.

## Decision

Keep the existing gateway and native-module operator package. The browser is a
read-only client of the same resource. It gets its own explicitly configured
`COMMANDER_WEB_CLIENT_ID`; no default impersonation, dynamic registration or
new authorization service is introduced. `/oauth/client.json` is descriptive.
`scripts/operator-auth-registration.mjs` prepares the exact ChefGroep Auth owner
request and nonsecret environment values, without making any request itself.

Authorization uses code plus S256 PKCE and the exact Commander resource with
`commander:read`. A short-lived HttpOnly SameSite=Lax cookie binds a pending
state to its initiating browser. Callback state, code and `iss` must be singular;
the issuer must match the configured identifier exactly. State is consumed once
only after its browser binding is verified. Provider error descriptions are
never reflected, and callback responses suppress referrers.

Access and refresh tokens stay in bounded process memory. A browser receives an
opaque HttpOnly session cookie, with the `__Host-` prefix and Secure on HTTPS.
The twelve-hour absolute browser-session limit remains. Each process admits at
most 512 pending logins, which expire after ten minutes; both stores have explicit
capacity bounds. This is resource admission, with deployment-specific abuse
controls still required at the trusted ingress. Restart ends these
browser sessions. Multi-replica deployments need an explicitly designed session
store or affinity before claiming transparent session continuity.

Browser login, callback, logout and protected reads require the exact configured
HTTPS `COMMANDER_APP_DOMAIN`. Without that setting, only actual loopback
development is admitted: the origin hostname, gateway bind and any available
socket peer must all be loopback. A spoofed `Host: localhost` on a tailnet bind
or an untrusted forwarded scheme cannot opt into this exception. Rejection
precedes token exchange and session side effects. Public pages and MCP transport
retain their existing contracts.

Every protected browser read revalidates the access token. A session serializes
concurrent validation and refresh, so an old response cannot overwrite newer
credentials. Near verified expiry it performs one resource-bound refresh with
the registered client id and no redirect URI. A successfully rotated response is
retained server-side while its introspection is temporarily unavailable, avoiding
replay of the consumed refresh token. Any failed exchange requires fresh
login instead of blindly replaying a potentially consumed credential.

Both browser API requests carry the original page's CSRF nonce in
`X-Commander-Session`. A session replacement in another tab is rejected before
reading data, even for the same subject. A late failed read invalidates its
captured server session without clearing a newer login's shared cookie.

Revocation, insufficient scope and identity changes end the local session. An
explicit temporary identity-service outage returns 503 and no private data; it
does not itself erase a valid session. Logout removes the local session and any
in-flight validation cannot resurrect it. This is explicitly **Commander logout**,
not central Auth logout or revocation of another client's grant.

`/app/api/session` projects only subject, exact issuer, resource, scopes, verified
expiry, client id and configured account/connection links. Links must be HTTPS
on the configured issuer origin, without credentials, queries or fragments.
Snapshot schema version 1 remains unchanged. No access token, refresh token,
service credential, raw output or unverified profile claim reaches the browser.

The Control Center provides separate overview, device, session, task, audit and
access views. Search and filters operate on the bounded observed snapshot. No
web execution authority is added: mutations remain on the existing MCP contracts.
The design uses a deep-blue navigation surface, a quiet light work surface and
restrained blue actions, with responsive navigation and explicit unknown,
unavailable, stale and unauthorized states. This updates ADR-0021's visual
direction without adding a frontend framework, external fonts or telemetry.

## Resource-server compatibility

Verified OAuth identities expose their access-token expiry to the browser-session
layer. Bearer authentication accepts scheme casing allowed by HTTP. JWKS handling
rejects encryption-only/ambiguous keys and unsupported critical JOSE extensions;
network key loading is single-flight. A previously unknown signing key can cause
one early refresh per `min(30 seconds, configured TTL)`. This does not introduce
token-selected key URLs or change introspection's default no-cache revocation
behavior.

## Verification and rollout

Regressions cover browser binding, issuer and duplicate parameter rejection,
PKCE, read-only registration, secret custody, concurrent renewal, rotated-token
validation outages, uncertain refresh, logout races and next-call revocation.
Browser checks exercise the real gateway cookie flow at desktop and phone sizes
with a synthetic identity provider; this does not prove live Auth acceptance.

Read the [Auth runbook](../ops/commander-control-center-auth.md) before rollout.
Choose and verify the actual issuer, read the existing registry, admit only the
reviewed browser client, provision the existing resource-service credential, and
deploy the reviewed artifact. Then prove human login/consent, refresh beyond five
minutes, MCP discovery/action, revocation and rollback separately. The observed
development Workers issuer and unavailable canonical Auth hostname must be
reconciled explicitly, never silently substituted.
