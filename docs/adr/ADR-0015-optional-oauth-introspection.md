# ADR-0015: Optional OAuth introspection at the gateway

Status: Accepted
Date: 2026-09-12
Related: ADR-0006, ADR-0007, ADR-0010, ADR-0020

## Decision

The gateway may authenticate incoming MCP requests through a configured HTTPS
introspection adapter. Commander has no required identity provider. The provider
owns human login, consent and grants; Commander owns execution policy, device
routing, jobs and audit. Static bearer and unauthenticated loopback deployments
retain their authentication contracts.

The adapter sends JSON `{token, resource}` to the configured endpoint, with a
separate resource-server service credential in the Authorization header. An active
response contains `active: true`, `sub`, `plane`, `scope`, `aud` and `exp` in Unix
seconds. Audience and plane must match exactly. This JSON endpoint is an explicit
adapter contract, not an assertion of RFC 7662 form-body compatibility.

Every MCP request is introspected, including requests using an existing session.
There is no positive cache. Token expiry, grant revocation, malformed responses,
network failures and resource mismatches deny access. A request has a three-second
deadline and a 16 KiB response limit. Redirects are refused. Only the configured
endpoint receives the user token; no issuer discovery is used to choose egress.

MCP sessions bind to authentication kind, subject and plane. Static bearer callers
have a separate service identity. OAuth identities cannot use or delete another
identity's session. Authenticated GET and DELETE requests and all noninitialize
POST requests require an existing session owned by the authenticated identity.
Initialization rejects a supplied session ID and creates a fresh bound session.
Unauthenticated loopback GET/DELETE transport probes retain their existing behavior.
OAuth execution retry keys also include the principal.

## Authorization

All OAuth requests require `commander:read`. State-changing operations additionally
require `commander:execute`. These grants do not expand Commander's configured
filesystem, process, service, screenshot or target policy.

| Operation                                                                 | Required scopes  |
| ------------------------------------------------------------------------- | ---------------- |
| Initialization, ping, tool/resource discovery and resource reads          | `commander:read` |
| Job get/list, lease get, service status, task status                      | `commander:read` |
| Workspace identify/inspect/read/list/search and the app inspector         | `commander:read` |
| Run, task run/start/cancel, job input/cancel, lease acquire/renew/release | Both             |
| Workspace claim/renew/assert/release/patch/snapshot/revert                | Both             |
| Service start/stop/restart/enable/disable, target prepare, screenshot     | Both             |
| Unknown tools/actions or new tools lacking an explicit classification     | Denied           |

The read scope includes file contents in allowed workspaces. Consent text must
state this. The execute scope permits operations on policy-allowed targets, not
unrestricted machine access. The table is enforced before remote forwarding.
Trusted catalog entries explicitly annotated read-only can use the read scope.

Each request leases policy with its authenticated principal. Shared policy objects
and downstream capability sets are unchanged. OAuth tool admission and local job
results carry the principal into the existing audit store. Remote hops keep their
independent service credential and downstream policy; the originating gateway
records the human admission. Human-token forwarding is forbidden.

## Limits

Revocation prevents subsequent requests; it does not cancel a job already admitted.
Session identity binding does not establish tenant isolation for durable jobs or
workspaces. Resource grants operate within the deployment's existing shared
execution policy. A deployment needing separate tenants must add explicit durable
resource ownership policy.

## Configuration

See `packages/gateway/README.md`. Deployment configuration owns the canonical
resource URL, authorization server, expected plane, service credential file and
network ingress. No ChefGroep hostname is embedded in core code.

## Amendment (2026-09-24): explicit JWKS is an alternative to introspection

ChefGroep Auth currently issues opaque Commander access tokens and validates them
at `POST /v1/introspect`. That remains the live adapter. A deployment may instead
set an explicit HTTPS JWKS URL (`COMMANDER_OAUTH_JWKS_URL`) and admit RS256 JWTs
whose `iss`, single `aud` (this resource URL), `plane`, `sub`, `scope` and `exp`
match the same contract. An optional `nbf` must be an integer NumericDate no later
than the current time; future or malformed not-before claims are denied.
Introspection and JWKS cannot be enabled together. The
gateway still does not perform OIDC discovery; the JWKS URL is configuration, not
a fetched authorization-server metadata document.

Introspection, JWKS and operator token-exchange JSON responses share a 16 KiB
streaming limit in addition to their request deadline. Oversized token responses
are rejected before token validation or browser-session creation.

Protected-resource metadata is served at both `/.well-known/oauth-protected-resource`
and `/.well-known/oauth-protected-resource{resource-path}`. Unauthenticated `/mcp`
responses include `WWW-Authenticate: Bearer resource_metadata="…"`.
