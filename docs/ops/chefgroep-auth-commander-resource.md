# Register Commander with ChefGroep Auth

This is the production registration for the Commander resource and the clients
that talk to it. It does not deploy Commander, rotate keys, or change fleet
hosts. Keep token values in the Auth and Commander secret stores; they do not
belong in git or chat.

## What must match

The public MCP URL is one string. It is the OAuth resource, the ChatGPT/Cursor
connector URL, and the `aud` of every Commander access token.

| Place                      | Variable or field                                              | Example shape                                                                                                 |
| -------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| ChefGroep Auth             | `COMMANDER_RESOURCE_URL`                                       | `https://<public-host>/mcp`                                                                                   |
| ChefGroep Auth resource id | `commander` (from `src/server/config.ts` when that env is set) | internal plane only                                                                                           |
| ChefGroep Auth scopes      | `commander:read`, `commander:execute`                          | already defined when the resource is registered                                                               |
| Commander gateway          | `COMMANDER_OAUTH_RESOURCE`                                     | identical to `COMMANDER_RESOURCE_URL`                                                                         |
| Commander gateway          | `COMMANDER_OAUTH_AUTHORIZATION_SERVER`                         | Auth origin, currently `https://auth.chefgroep.online` for the internal plane                                 |
| Commander gateway          | `COMMANDER_OAUTH_INTROSPECTION_URL`                            | `{issuer}/v1/introspect`                                                                                      |
| Commander gateway          | `COMMANDER_OAUTH_SERVICE_TOKEN_FILE`                           | private file mode `0600` matching Auth `SERVICE_KEY_COMMANDER` (or the legacy `SERVICE_KEYS.commander` entry) |
| Commander gateway          | `COMMANDER_OAUTH_PLANE`                                        | `internal`                                                                                                    |
| Commander browser          | `COMMANDER_WEB_CLIENT_ID`                                      | the exact owner-admitted interactive client id                                                                |
| Commander browser          | `COMMANDER_APP_DOMAIN`                                         | the exact public HTTPS browser origin registered in the callback                                              |

Do not put credentials, query strings or fragments on the resource URL. The
development value historically used with Auth is
`https://commander-dev.chefgroep.online/mcp`. Pick the live hostname first, then
set both sides to that exact URL.

## Introspection credential

Auth's dedicated `SERVICE_KEY_COMMANDER` binding takes precedence over the
legacy `SERVICE_KEYS` JSON object keyed by resource id. Commander sends the matching
value as `Authorization: Bearer` on `POST /v1/introspect` with JSON
`{token, resource}`. The `resource` field must be the same public MCP URL.

Provision only the Commander resource credential. Do not paste the object into
Commander env files; point `COMMANDER_OAUTH_SERVICE_TOKEN_FILE` at a private
file.

## Clients Auth must allow

Auth uses an explicit owner-managed client registry. The verified 2026-11-07
source has built-in ChatGPT, development Codex CLI and ChefStatus clients, but
no built-in Commander browser client. Auth advertises
`client_id_metadata_document_supported: false`: publishing
`{gateway-origin}/oauth/client.json` does **not** admit a client.

Register the exact browser client, callback, resource and `commander:read` scope
using Auth's existing owner-protected `/v1/admin/clients` API. Then configure
`COMMANDER_WEB_CLIENT_ID`. Until that setting exists, the web interface honestly
reports that browser login is not configured; the MCP resource remains available.
Other MCP clients require their own admitted client identities. Commander never
impersonates ChatGPT or uses browser cookies as MCP bearer credentials.

The [Control Center Auth runbook](commander-control-center-auth.md) pins the
current Auth contract and generates a concrete, non-mutating registration plan.
It also records the observed development issuer mismatch; do not switch from the
advertised Workers issuer to an unavailable canonical hostname automatically.

Optional later: Auth can publish site-root OIDC discovery and a JWKS for
Commander access tokens. Until then Commander uses introspection. If Auth later
offers JWKS, set `COMMANDER_OAUTH_JWKS_URL` and unset the introspection pair.
Never configure both.

## Packaged OAuth configuration for ChatGPT and Codex

The first-party package generator defaults to plain Streamable HTTP wiring.
Select an OAuth variant only after checking the exact protected-resource and
authorization-server metadata. The current ChefAuth-compatible direct DCR
variant reads at most 64 KiB of public JSON from standard input with two objects:
`protectedResource` (the resource's public discovery response) and
`authorizationServer` (the advertised issuer's public discovery response).

Run from the repository root. Create the parent directory, not the package
directory: the generator refuses to overwrite an existing package.

```sh
mkdir -p ./dist
node scripts/package-chatgpt-plugin.mjs --mcp-url https://YOUR_APPROVED_HOST/mcp --out ./dist/new-commander-dcr-plugin --oauth-dcr --oauth-metadata-stdin < ./verified-public-oauth-metadata.json
```

The metadata must name the exact MCP resource, exactly one matching HTTPS
issuer, and `commander:read`. For this Commander profile the issuer itself must
also advertise `commander:read`; resource-side scopes alone cannot establish
that a development or production issuer can grant it. The issuer must advertise authorization-code
grants, S256, public-client token authentication and same-origin HTTPS
authorization, token and registration endpoints. The package includes only
the validated metadata fields, with `client.mode=dcr` and
`defaultScopes=[commander:read]` in the OpenAI-specific server extension.
It does not register an OAuth client, authorize a user, or deploy a gateway.
This OpenAI-specific direct variant is not a strict vendor-neutral Agent
Plugins manifest. Do not use it alongside a registered app ID or substitute
it for the existing Marketplace app binding. Keep the metadata file free of
credentials; it is not copied into the package.

The legacy `--oauth-cimd` option preserves the existing plugin-level OpenAI
compatibility overlay with read/execute defaults. Use it only where the actual
issuer and client support CIMD. It does not add a server-level extension to
the portable MCP file. Never request the union of issuer-wide scopes.

ChefGroep Auth development includes the Codex client-ID and ephemeral loopback
redirect support from
[Auth PR #141](https://github.com/GroepOnline/chefgroep-auth/pull/141).
ChatGPT Web has a _different_ stable CIMD client and HTTPS redirect. The Auth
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
- `GET /`, `/connect`, `/app`, `/app/login`, `/app/callback`, `/ui/*`, `/oauth/client.json`
- `GET /app/api/snapshot`, `/app/api/session`
- `POST /app/logout`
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
3. ChatGPT (with a valid, explicitly admitted or dynamically registered client)
   can complete PKCE and call `initialize`; verify the actual user consent.
4. Operator `/` renders Dutch connect copy with that same MCP URL.

Static bearer may remain configured for machine callers. It is a different
identity from OAuth users.
