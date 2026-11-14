# Commander remote MCP — v0.3.6 promotion + Auth introspection (4 November 2026)

**State:** Public development canary promoted from the v0.3.3 overlay to the
immutable v0.3.6 release install. OAuth validation mode switched from JWKS to
online introspection via ChefGroep Auth `/v1/introspect`; machine bearer
compatibility preserved. Interactive ChatGPT user-consent acceptance remains
the open gate.

This supersedes the JWKS-mode section of `2026-10-17-remote-mcp-oauth.md`.

## Active data path

1. Remote MCP client -> `https://commander-dev.chefgroep.online/mcp`.
2. Cloudflare Tunnel `agent-control-plane` on **jan** -> loopback
   `127.0.0.1:18795`. Ingress configuration unchanged.
3. User unit `chefgroep-commander-v033-canary.service` (historical name) ->
   shared immutable release install
   `~/.local/share/chefgroep-commander/releases/4941ec5b94dbdedf69976af9fa12925b511d5faf`,
   source `4941ec5`, native runtime, device
   `dev_085ed7068dcc56647f85aa9850cd89ac`.
4. Gateway enforces machine bearer **or** OAuth resource tokens validated by
   online introspection against
   `https://chefgroep-auth-development.divine-salad-6a18.workers.dev/v1/introspect`.
5. Auth registers the _exact_ resource
   `https://commander-dev.chefgroep.online/mcp` with `commander:read`
   (required) and `commander:execute` scopes, roles `owner`/`operator`,
   plane `internal`.

## Runtime drop-ins

`~/.config/systemd/user/chefgroep-commander-v033-canary.service.d/`:

- `20-hotfix-es256.conf` — ES256 JWT support (kept).
- `30-oauth-origin.conf` — `COMMANDER_OAUTH_RESOURCE`,
  `COMMANDER_OAUTH_AUTHORIZATION_SERVER`, `COMMANDER_OAUTH_PLANE=internal`.
- `40-oauth-introspection.conf` — `COMMANDER_OAUTH_INTROSPECTION_URL`,
  `COMMANDER_OAUTH_SERVICE_TOKEN_FILE` (secret file outside repo),
  `UnsetEnvironment=COMMANDER_OAUTH_JWKS_URL`.
- `50-v036.conf` — repoints `WorkingDirectory`/`ExecStart` at the
  `releases/4941ec5...` install; workspace/jobs dirs under
  `~/.local/state/chefgroep-commander-public/`.

Only one of JWKS or introspection may be set; the canary uses introspection so
human ChatGPT access tokens (opaque) validate online. Machine bearer
(`COMMANDER_BEARER_TOKEN_FILE`) stays valid for existing callers.

## Verified (4 November 2026)

- `/healthz` 200: `version=0.3.6`, `source_sha=4941ec5b94db...`, native,
  persistence healthy, `auth_required=true`.
- Protected-resource metadata: exact resource URL, issuer, both commander
  scopes.
- Anonymous `/mcp` initialize: **401**. Invalid token: **401**.
- Machine bearer: initialize + `tools/list` OK (9 tools incl.
  `machine.workspace.inspect` with `_meta.ui.resourceUri`).
- `resources/list` + `resources/read` serve
  `ui://commander/workspace-v1.html` (`text/html;profile=mcp-app`).
- `machine.devices` via bearer: inventory `ready`, one `local` device —
  `remote_routes=0` means no remote devices are registered, not a failure.
- Auth `/v1/introspect` reachable with the service credential; correct
  request shape `{token, resource}`; dummy token returns `{active:false}`.

## Contract notes (auth side)

- `/authorize` and `/oauth/token` require exactly one `resource` parameter;
  issued-token audience is bound to it.
- `/v1/introspect` returns `{active, sub, plane, scope, aud, exp}`; `aud`
  echoes the registered resource URL — always equal to the requested
  resource when the service-key lookup succeeds.
- Token scopes must be a subset of the stored connection's scopes; the
  connection must hold `commander:read` for MCP `tools/list` (the gateway
  rejects OAuth callers without it as `insufficient_scope`).

## Open gate

Real ChatGPT consent -> token -> `tools/list` -> read-only tool call ->
revoke -> denial. Suspected failure for pre-existing connections: grants
consented before the resource-scope contract lack `commander:read`, yielding
"authentication succeeded, action discovery failed". Remedy: revoke stale
Commander connections, reconnect, re-consent.

## Optional introspection cache (post-0.3.6, #336)

Every authenticated request costs one remote introspection call
(~40-230 ms against the dev Auth worker). The merged code adds opt-in
caching, all disabled by default so instant revocation is unchanged:

- `COMMANDER_OAUTH_INTROSPECTION_CACHE_MS` (0-60000, default 0): caches
  positive results; each entry expires at min(TTL, token `exp`), keys are
  sha256(token), map capped at 256. A revoked token stays accepted at most
  TTL ms — pick the revocation window consciously (e.g. 5000).
- `COMMANDER_OAUTH_INTROSPECTION_NEGATIVE_CACHE_MS` (0-60000, default 0):
  caches **401 only**; 503/unavailable responses are never cached, so an
  Auth outage does not extend denials.
- `COMMANDER_OAUTH_JWKS_CACHE_MS` (0-3600000, default 60000): JWKS document
  TTL — irrelevant while the canary uses introspection.
- Concurrent same-token requests share one in-flight introspection call
  (single-flight, always on).

To enable on the canary: add a `60-oauth-cache.conf` drop-in under the
service's `.d/` directory with `Environment=COMMANDER_OAUTH_INTROSPECTION_CACHE_MS=5000`,
then `systemctl --user daemon-reload && systemctl --user restart
chefgroep-commander-v033-canary`. Verify `/healthz` and one bearer call
afterwards. Rollback: remove the drop-in and restart — code defaults to off.
