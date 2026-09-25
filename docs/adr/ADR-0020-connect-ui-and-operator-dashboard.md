# ADR-0020: Connect pages and a read-only operator dashboard on the gateway

Status: Accepted
Date: 2026-09-24
Related: ADR-0006, ADR-0007, ADR-0013, ADR-0015

## Decision

The gateway serves a first-party HTML surface for humans next to Streamable HTTP
MCP. It is not a second product and not the ChatGPT MCP App iframe
(ADR-0013). `packages/gateway/src/web-app.mjs` is reached through
`app-surface.mjs`; the ChatGPT workspace resource stays separate.

Public routes:

| Path | Who | Auth |
| ---- | --- | ---- |
| `/`, `/connect`, `/ui/connect.css`, `/ui/connect.js` | Anyone who can reach the gateway | None. Copy is Dutch. The MCP URL is the configured resource, not a guessed hostname. |
| `/oauth/client.json` | ChefGroep Auth CIMD fetch | None. Client id is `{origin}/oauth/client.json`. |
| `/app/login`, `/app/callback` | Browser | PKCE authorization code against the advertised authorization server, resource = this Commander URL, scope `commander:read`. |
| `/app`, `/app/api/snapshot` | Browser | HttpOnly `SameSite=Lax` cookie. The access token is revalidated on every snapshot (introspection or JWKS) and is never written into HTML. |
| `/app/logout` | Browser | POST, CSRF field, optional `Origin` match. |

MCP clients still authenticate with a bearer access token (OAuth or static). The
operator cookie is a different session. A static bearer remains valid for machines.

The first slice is read-only: health, devices, MCP sessions, recent jobs, redacted
audit. Mutation tools stay on `/mcp` with `commander:execute`.

## Security

- CSP is `default-src 'none'` with `'self'` for style, script, img, font and connect.
  No `unsafe-inline`. Assets are self-hosted; no CDN or remote font.
- Loopback HTTP cookies cannot use `__Host-`; HTTPS uses `__Host-commander-web`.
- Audit fields pass through the existing redaction helper. Raw stdout, env and
  tokens are not selected.
- `/healthz` stays unauthenticated and must not name the issuer or tokens.

## Consequences

ChefGroep Auth must admit this CIMD client id (and other MCP client ids besides
ChatGPT) before the operator login or a non-ChatGPT first connection can complete
against the live authorization server. Commander does not embed Auth hostnames.
Registering the production resource URL is a deployment step; see
`docs/ops/chefgroep-auth-commander-resource.md`.
