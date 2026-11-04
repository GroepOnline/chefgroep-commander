# Register Commander with ChefGroep Auth

This is the production registration for the Commander resource and the clients
that talk to it. It does not deploy Commander, rotate keys, or change fleet
hosts. Keep token values in the Auth and Commander secret stores; they do not
belong in git or chat.

## What must match

The public MCP URL is one string. It is the OAuth resource, the ChatGPT/Cursor
connector URL, and the `aud` of every Commander access token.

| Place | Variable or field | Example shape |
| ----- | ----------------- | ------------- |
| ChefGroep Auth | `COMMANDER_RESOURCE_URL` | `https://<public-host>/mcp` |
| ChefGroep Auth resource id | `commander` (from `src/server/config.ts` when that env is set) | internal plane only |
| ChefGroep Auth scopes | `commander:read`, `commander:execute` | already defined when the resource is registered |
| Commander gateway | `COMMANDER_OAUTH_RESOURCE` | identical to `COMMANDER_RESOURCE_URL` |
| Commander gateway | `COMMANDER_OAUTH_AUTHORIZATION_SERVER` | Auth origin, currently `https://auth.chefgroep.online` for the internal plane |
| Commander gateway | `COMMANDER_OAUTH_INTROSPECTION_URL` | `{issuer}/v1/introspect` |
| Commander gateway | `COMMANDER_OAUTH_SERVICE_TOKEN_FILE` | file mode `0600` containing the Auth `SERVICE_KEYS.commander` value |
| Commander gateway | `COMMANDER_OAUTH_PLANE` | `internal` |

Do not put credentials, query strings or fragments on the resource URL. The
development value historically used with Auth is
`https://commander-dev.chefgroep.online/mcp`. Pick the live hostname first, then
set both sides to that exact URL.

## Introspection credential

Auth `SERVICE_KEYS` is a JSON object keyed by resource id. Commander sends that
value as `Authorization: Bearer` on `POST /v1/introspect` with JSON
`{token, resource}`. The `resource` field must be the same public MCP URL.

Create or replace only the `commander` entry. Do not paste the object into
Commander env files; point `COMMANDER_OAUTH_SERVICE_TOKEN_FILE` at a private
file.

## Clients Auth must allow

As of 2026-09-24 Auth `/authorize` and `/oauth/token` accept only
`https://chatgpt.com/oauth/client.json`. That is enough for ChatGPT Developer
Mode. It is not enough for:

- Claude, Cursor, Codex or a generic MCP client with its own CIMD URL;
- the Commander operator pages, which publish `{gateway-origin}/oauth/client.json`.

Before a first non-ChatGPT connection or the dashboard login can succeed against
live Auth, Auth needs an allowlist (or CIMD fetch) for those client ids. Do that
in the Auth repository. Commander will not impersonate the ChatGPT client id.

Optional later: Auth can publish site-root OIDC discovery and a JWKS for
Commander access tokens. Until then Commander uses introspection. If Auth later
offers JWKS, set `COMMANDER_OAUTH_JWKS_URL` and unset the introspection pair.
Never configure both.

## Packaged OAuth configuration for ChatGPT and Codex

The first-party package generator defaults to plain Streamable HTTP wiring because
existing deployments can use an ingress-managed bearer instead of OAuth. For a
Commander endpoint with protected-resource metadata and ChefGroep Auth as its
issuer, generate an explicitly scoped CIMD package:

```sh
node scripts/package-chatgpt-plugin.mjs --mcp-url https://commander-dev.chefgroep.online/mcp --out /tmp/new-commander-oauth-plugin --oauth-cimd
```

`--oauth-cimd` adds OpenAI OAuth metadata to portable `mcp.json` with
`auth.type=oauth`, `auth.client.mode=cimd`, `baseScopes=[commander:read]`, and
`defaultScopes=[commander:read, commander:execute]`. It does not include a
credential or change a gateway's runtime. Without the flag the generator
preserves legacy wiring. Never request the union of issuer-wide scopes: the
Commander resource accepts only its own scopes.

ChefGroep Auth development includes the Codex client-ID and ephemeral loopback
redirect support from
[Auth PR #141](https://github.com/GroepOnline/chefgroep-auth/pull/141).
ChatGPT Web has a *different* stable CIMD client and HTTPS redirect. The Auth
development preflight (`scripts/verify-codex-dev-authorize.py` in the Auth repo)
checks a consent redirect but cannot prove user SSO, token exchange, MCP
`initialize`, `tools/list`, or connected remote device routes. In a Codex app,
plugin-provided MCP servers appear under **From plugins** and may not appear
in `codex mcp list`. The **Authenticate** button indicates that the user has not
yet completed a grant in that client, not that anonymous HTTP 401 is a defect.

## Ingress

Route to the same gateway process:

- `POST/GET/DELETE /mcp`
- `GET /.well-known/oauth-protected-resource`
- `GET /.well-known/oauth-protected-resource/mcp`
- `GET /`, `/connect`, `/app`, `/ui/*`, `/oauth/client.json`
- `GET /healthz` (unauthenticated)

Do not put Access in front of `/mcp` or the protected-resource documents if MCP
clients need to complete OAuth themselves. Device daemons stay off the public
edge.

## Checks after registration (no secrets)

1. `GET https://<public-host>/.well-known/oauth-protected-resource/mcp` returns
   `resource` equal to the public MCP URL and `authorization_servers` equal to
   the Auth origin.
2. `POST /mcp` without a token is 401 with `WWW-Authenticate` containing
   `resource_metadata`.
3. ChatGPT (once Auth still allows its CIMD id) can complete PKCE and call
   `initialize`.
4. Operator `/` renders Dutch connect copy with that same MCP URL.

Static bearer may remain configured for machine callers. It is a different
identity from OAuth users.
