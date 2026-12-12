# packages/gateway

Stateless `commander-gateway` MCP facade (CHE-167 / ADR-0006).

ChatGPT, hosted Cursor/Codex, and Kater speak **Streamable HTTP** at `POST /mcp`. Stdio lives in `packages/mcp-compat` for local clients only.

## Bootstrap bind

Loopback only (`127.0.0.1`). Do not expose this process on a public interface. Ingress adapters (ADR-0007) sit in front: optional OpenAI Secure MCP Tunnel, Cloudflare Access/Tunnel as alternative/fallback, or direct Streamable HTTP. None of those replace this package. Tailscale is gateway-to-`commanderd`, not ChatGPT-to-device. Gateway health does not require OpenAI.

Optional OpenAI Secure MCP Tunnel is a separate ingress adapter (`packages/ingress-openai-tunnel`). The gateway does not require `tunnel-client` to start.

## Tools

`machine.run` requires `device_id`. PID-only routing fails closed.

On Linux, an explicit `nativeCommanderdPath` option or `COMMANDER_COMMANDERD_BIN` enables the CHE-203 native execution seam for `machine.run`. The gateway still owns auth/policy/session preparation; `commanderd` owns the actual child PID/process group. A persistent `persistDir` is required for this opt-in path. Without the binary setting, the existing Node supervisor remains the compatibility fallback. With `persistDir`, `machine.task` uses a separate native task ledger plus persistent `commanderd supervise-json`, preserving `run/start/status/cancel` without Node child-process ownership.

## Optional OAuth

Set all five variables to enable the introspection adapter:

| Variable                               | Value                                                            |
| -------------------------------------- | ---------------------------------------------------------------- |
| `COMMANDER_OAUTH_RESOURCE`             | Exact public HTTPS resource URL, including its path              |
| `COMMANDER_OAUTH_AUTHORIZATION_SERVER` | Authorization server URL advertised to clients                   |
| `COMMANDER_OAUTH_INTROSPECTION_URL`    | HTTPS endpoint accepting JSON `{token,resource}`                 |
| `COMMANDER_OAUTH_SERVICE_TOKEN_FILE`   | Private file containing the resource-specific service credential |
| `COMMANDER_OAUTH_PLANE`                | Exact expected plane identifier                                  |

Partial configuration refuses startup. The resource and introspection URLs cannot
contain credentials, query strings or fragments. Keep the credential file private
and out of Git. `COMMANDER_BEARER_TOKEN_FILE` may remain configured for independent
service callers; it represents a different identity from OAuth users.

The adapter requires `active: true`, a nonempty `sub`, matching `plane` and `aud`,
a space-delimited `scope`, and an unexpired integer `exp` in Unix seconds. It
introspects each request without caching success. Unavailable introspection returns
503; invalid tokens return 401. A request rejected for insufficient scope at the
HTTP layer returns 403. If an authenticated `tools/call` reaches tool-specific scope
validation, a denial instead returns HTTP 200 with `result.isError: true` and a
challenge in `result._meta["mcp/www_authenticate"]`. Clients must check the tool
result before treating HTTP 200 as success. Discovery and the
401/403 challenge advertise the resource's protected-resource metadata URL at both
`/.well-known/oauth-protected-resource` and `/.well-known/oauth-protected-resource/mcp`.

Alternatively, set `COMMANDER_OAUTH_JWKS_URL` with `COMMANDER_OAUTH_RESOURCE`,
`COMMANDER_OAUTH_AUTHORIZATION_SERVER` and `COMMANDER_OAUTH_PLANE` to validate
RS256 access tokens against an explicit JWKS document. Do not combine JWKS with
introspection. Commander does not discover JWKS from OIDC metadata.

| Variable                    | Value                                                                     |
| --------------------------- | ------------------------------------------------------------------------- |
| `COMMANDER_OAUTH_JWKS_URL`  | HTTPS JWKS URL (optional; mutually exclusive with introspection)          |
| `COMMANDER_OAUTH_TOKEN_URL` | Token endpoint the operator web uses (defaults to `{issuer}/oauth/token`) |
| `COMMANDER_CONNECT_UI`      | Set `0` to disable the connect pages and operator dashboard               |

The connect UI is served by the same gateway process (`/`, `/connect`, `/app`).
Operator login is a cookie session after PKCE against ChefGroep Auth. It is not
an MCP client token. Static bearer remains valid for machine callers and is a
different identity. Ingress must route `/mcp`, both protected-resource metadata
paths, `/`, `/connect`, `/app`, `/ui/*` and `/oauth/client.json` to this process.

`commander:read` permits metadata, status and reading files within the configured
policy. `commander:execute` additionally permits execution and mutation on allowed
targets. Existing Commander policy still applies. The complete action mapping,
session identity contract, audit behavior and revocation limits are in
[ADR-0015](../../docs/adr/ADR-0015-optional-oauth-introspection.md). Operator web
behavior is [ADR-0020](../../docs/adr/ADR-0020-connect-ui-and-operator-dashboard.md).

OAuth-enabled `tools/list` responses advertise `securitySchemes` and its
ChatGPT compatibility mirror `_meta.securitySchemes`. The read-only workspace
inspector requests `commander:read`; mixed-action and execution tools
conservatively request both scopes. Actual authorization remains action-specific:
these discovery hints grant no capabilities. Static-bearer-only deployments do
not advertise OAuth or claim `noauth`, and never embed a credential in metadata.

The default listener is loopback. `COMMANDER_FLEET_HOST` may add the host's tailnet
address; that address is reachability, not a caller identity, and the process
will not listen there unless a bearer token or `COMMANDER_OAUTH_AUTHORIZATION_SERVER`
is configured. Public wildcards stay refused. The ingress must route `/mcp` and the
advertised `/.well-known/oauth-protected-resource...` path to this gateway.

## Remote hops

An explicit remote `device_id` is forwarded through the injected remote router. The
hop is gated per caller identity, not per server configuration: an anonymous caller
cannot forward when gateway auth is required. `machine.screenshot` authenticates the
caller before the route lookup, then answers `UNKNOWN_DEVICE` precisely, then
forwards; local `screenPolicy` never runs for a remote target. See
[ADR-0016](../../docs/adr/ADR-0016-authenticate-screenshot-hops-before-remote-forward.md).

## Tests

From repo root: `npm test` (includes `tests/gateway`).
