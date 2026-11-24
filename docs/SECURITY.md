# Security model

## Security stance

Commander exposes code execution. A shell is not made safe by checking command strings. The security boundary must be identity + capabilities + filesystem/process isolation + explicit network/secret policy.

## Public product and demonstration boundary

An externally reachable **Control Center** or limited demo is not permission to expose the internal fleet. Browser, ChatGPT App and visitor requests enter the authenticated gateway and can only use the capabilities of their verified principal. A public demo requires a **separate disposable target class, isolated identity, bounded allowlisted commands, separate service-side provider credentials, finite TTL, quota/spend budget, redacted receipts and independent provider teardown readback**. A model, cookie or client-selected target ID cannot mint real-host authority.

The [public-demo acceptance contract](PUBLIC-PRODUCT-DEMO-GRANT.md) and [Product Experience](PRODUCT-EXPERIENCE.md) add UX and negative-test obligations; they do not reduce any existing capability, device enrollment, consent or daemon security invariant. Keep private devices without public inbound ports, and do not deploy a mocked grant demo as an executable product.

## Core invariants

1. No unexpected external egress from the daemon or gateway.
2. Telemetry is first-party, explicit and off by default during bootstrap.
3. Device daemons have no required public inbound port.
4. `allowedDirectories` has no implicit home-directory fallback.
5. Durable sessions/jobs are explicitly device-scoped.
6. Secrets are not inherited wholesale from the parent service environment.
7. Audit search indexes redacted metadata/summaries, not raw secrets.
8. Destructive file writes require transactional pre-image capture.
9. Untrusted execution must not rely on `blockedCommands` for containment.
10. Upstream updates never auto-merge into production Commander code.

Daytona runtime egress is destination-allowlisted: the default HTTPS API host is
`app.daytona.io`. Self-hosted/private deployments must explicitly configure
`COMMANDER_DAYTONA_APPROVED_API_HOSTS` with comma-separated hostnames; the
aliases `COMMANDER_DAYTONA_APPROVED_HOSTS`, `DAYTONA_API_ALLOWED_HOSTS` and
`DAYTONA_ALLOWED_API_HOSTS` are accepted for deployment compatibility. The
runtime rejects malformed URLs, non-HTTPS URLs, credentials/query fragments,
and hosts absent from that allowlist before loading the provider SDK.

SDK telemetry is fail-closed: `otelEnabled` is forced to `false` in the
Daytona config, and the runtime additionally rejects `DAYTONA_OTEL_ENABLED`
or `DAYTONA_EXPERIMENTAL_OTEL_ENABLED` set to `true` before the SDK loads,
because the SDK honours those environment variables independently.

## Capability examples

```text
fs.read:/srv/foo/**
fs.write:/srv/foo/**
process.exec:sandboxed
process.exec:trusted
process.signal:own
network.egress:none
network.egress:restricted
secrets.use:github-prod
system.service:restart:chef-*
screen.capture
```

A regex/command denylist may remain as a UX guard, but it is not authorization.

`process.exec:sandboxed` also requires an execution backend that installs the
sandboxed filesystem and network restrictions before starting the program.
No execution backend can declare that enforcement yet: the supervisor gates
every execution path as `execConfinement: 'none'`, so sandboxed-class
execution always denies until CHE-166 lands OS isolation in commanderd
(the declared `execConfinement` field is inert). Capability checks,
environment sealing and
cwd authorization are request authorization only; they do not confine the
running child. A backend that cannot install those restrictions must deny
sandboxed execution rather than run the program with the gateway account's
ambient filesystem/network authority. Ambient execution remains possible only
through the explicit trusted class (`process.exec:trusted`,
`COMMANDER_EXEC_POLICY_CLASS=trusted`); it is a deployment decision, never a
caller claim.

## Principal model

Every request must resolve to a principal. Principals may represent a human, ChatGPT client, Cursor worker, Kater chain, CI identity or service account.

Audit events record principal, device, session, action, result, timestamps and mutation references. Execution events additionally record adapter/correlation/repo metadata and a command hash; raw command strings are not retained as execution metadata. Device routing treats host health, adapter health and credential lifecycle as separate fail-closed inputs.

## Secrets

Default child environments should be constructed from an allowlist, not copied from the daemon's complete environment. Secret material should enter jobs only when a capability explicitly permits it.

Name-based filtering (`packages/policy/src/secrets.js`) is the second layer, applied to an explicitly supplied environment or overlay. It must classify by what a variable *holds*, not by what its name mentions: OAuth issuer, token, JWKS and introspection endpoints are public metadata and stay visible to children, while `*_TOKEN_FILE` paths stay filtered because they point at credential material. A filter that swallows `COMMANDER_OAUTH_AUTHORIZATION_SERVER` removes the all-or-nothing OAuth configuration from every scrubbed child.

Preferred secret injection methods:

- short-lived environment entry scoped to one job;
- file descriptor/stdin injection;
- temporary credential file with restrictive permissions and immediate cleanup;
- brokered token retrieval with TTL.

Redact known secret values and common token formats before audit/output persistence. Redaction is defense in depth, not permission to log everything.

## Isolation roadmap

Linux first:

- dedicated service user;
- process groups + cgroups for cleanup/resource budgets;
- namespaces where appropriate;
- seccomp profile by execution class;
- Landlock/path restrictions where practical;
- explicit network namespace/egress policy for sandboxed jobs.

Trusted host-admin execution remains possible, but only through an explicit capability and separate policy class.

The device host form is native `commanderd` under its own systemd service user. An unauthenticated bus that runs `sh -c`, a permissions graph, `User=root`, and a scratch image with `docker.sock` or the host root mounted are rejected. A later bus connection must be opened outbound from the device, and it may only carry signed protocol messages, never shell strings (ADR-0028).

Screen capture is also trusted-only. `screen.capture` must be granted explicitly and does not authorize bypassing Wayland/XDG Desktop Portal consent or desktop-session security. Wayland portal denial/cancellation/timeout never falls through to X11; X11 is eligible only for an explicitly reported X11 session. Enabling the capability requires gateway bearer authentication. The capture helper receives only an allowlisted desktop environment, outputs live under an owner-only directory as `0600` files, and managed screenshots expire on a bounded retention timer. Startup reconciliation deletes already-expired files and re-arms remaining TTL so a restart cannot leave live captures without a timer. Failed `metadataFor()` after a helper write unlinks the PNG. Enabled capture consumes a capture rate limit and a live file/byte budget. A typed MCP image is included only when its base64 `data` string is at most 8 MiB characters; larger captures succeed with `image_omit_reason: encoded_size_cap` and keep device-local `file_ref` plus sha256 `blob_ref`. Capture artifacts remain device-local unless another explicitly authorized evidence/export path moves them.

## Audit integrity

SQLite is the local index/store, but append-only behavior must be enforced in the application and DB schema/triggers. Events are hash chained:

```text
previous_hash
canonical_event
-> event_hash
```

Periodically sign/checkpoint the chain so deletion or mutation becomes detectable. FTS5 should index safe summaries and metadata. Large/raw output belongs in referenced blobs.

## Transport

External clients (including ChatGPT) speak Streamable HTTP MCP to the gateway (ADR-0006). Ingress is adapter-shaped (ADR-0007):

- **OpenAI Secure MCP Tunnel** (optional): outbound HTTPS from a pinned `tunnel-client-runtime` to `api.openai.com:443` `/v1/tunnels/*`. ChatGPT attaches a `tunnel_id`. MCP payloads then traverse OpenAI; this is not a strict-local-auth path. Restricted runtime keys (Tunnels Read + Use only) live in adapter secret files and are **not** copied into `commanderd` child environments. Adapter health (`/healthz`, `/readyz`, last successful poll) is **not** Commander health.
- **Cloudflare Access/Tunnel** (alternative/fallback public edge): authenticate at Cloudflare Access/OAuth where that path requires it.
- **Direct Streamable HTTP** and **stdio** remain valid.

Loopback gateway binds stay unauthenticated unless a bearer or OAuth authenticator is configured. That opt-in is for local and test use. Any non-loopback listener, including a tailnet fleet host, is transport only: the process refuses to listen unless a non-empty bearer token or `COMMANDER_OAUTH_AUTHORIZATION_SERVER` is configured, and every `/mcp` method on that process must authenticate. An empty or whitespace-only token is not configured. `/healthz` may stay unauthenticated and must not return credentials or the issuer. Public wildcards stay refused. Gateway-to-device routing uses the private network (Tailscale); a tailnet source address is not a caller identity. `commanderd` has no OpenAI dependency and no public inbound port from any ingress adapter. Device identity should evolve toward per-device keypairs/mTLS-equivalent authenticated channels rather than shared bearer secrets; the target model (keypair pairing with operator-verified fingerprint, four separate device states, signed per-action leases) is `docs/adr/ADR-0017-device-enrollment-and-signed-execution-leases.md`. Do not reintroduce Desktop Commander hosted remote or Supabase.

Optional MCP OAuth (ADR-0015, ADR-0020) is a resource-server adapter. The
gateway advertises RFC 9728 protected-resource metadata at
`/.well-known/oauth-protected-resource` and `/.well-known/oauth-protected-resource/mcp`,
points `authorization_servers` at the configured ChefGroep Auth origin, and on
unauthenticated `/mcp` returns `WWW-Authenticate` with `resource_metadata`.
Tokens are validated by JSON introspection (`{token, resource}`) or by an
explicit JWKS URL, never by discovering keys. Audience is this Commander
resource URL. `commander:read` and `commander:execute` gate tools; they do not
replace filesystem, process or screenshot policy. `blockedCommands` is not a
security boundary. Static bearer remains for machine clients and is a separate
identity from OAuth users.

The operator HTML on `/`, `/connect` and `/app` is same-origin, CSP without
`unsafe-inline`, and cookie-authenticated separately from MCP bearer tokens.
Access tokens and service credentials must not appear in HTML, `/healthz`, or
audit FTS. Device daemons stay private.

Enabling the OpenAI adapter is an explicit, optional egress exception. Core daemon/gateway unexpected-egress tests stay fail-closed; they must not require OpenAI reachability.

## Required security tests

- zero unexpected egress test under normal tool use;
- attempts to access outside allowed paths fail closed;
- session cannot migrate to another device by PID collision;
- environment inheritance test proves unrelated service secrets are absent;
- canceled/timed-out jobs leave no child process/zombie;
- transactional write crash test preserves original file;
- audit mutation/deletion is detected by chain verification;
- snapshot restore reproduces the expected pre-image;
- Cloudflare/Tailscale routing does not expose a daemon publicly;
- OpenAI ingress adapter disabled: `commander-gateway` `/healthz` stays green and `commanderd` is unchanged;
- OpenAI ingress adapter, when enabled, has no public inbound on `commanderd` and does not inherit service secrets.

## Deployment constraint

Do not replace the current Desktop Commander service until baseline compatibility and rollback are proven on a non-critical canary host.
