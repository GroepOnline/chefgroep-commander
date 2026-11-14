# E2E auth integration verdict — 2026-11-09

Scope: is authentication fully integrated in the gateway? Proven against the
running gateway, not only by reading code.

- Head: `1f75f58809d28e8a07a7b838d5b10ef05b5508d1` (branch `ci/e2e-auth-verify`)
- Host: laptop `joep`, worktree `worktrees/e2e-main`, Node v24.18.0
- Method: `npm ci` + focused auth test set, then live loopback gateways on
  dedicated ports 18901–18907 (the shared 18791 instance was never touched),
  driven with curl over `POST /mcp` Streamable HTTP.

## Verdict per layer

| Layer | Integrated? | Evidence |
|---|---|---|
| Static bearer (JWT-free shared token) | **JA** | Live 401/200 + scope below |
| OAuth resource server (RS256 via JWKS) | **JA** | Live local HTTPS JWKS, scope enforcement below |
| Forward-auth / remote device hop | **JA** | Live hub→device hop with per-route bearer below |
| Fleet bind (non-loopback) | **JA** | Live fail-closed bind refusal below |

## Unit/integration test run

```
node --test --test-reporter spec \
  tests/gateway/auth.test.mjs tests/gateway/jwt.test.mjs \
  tests/gateway/oauth.test.mjs tests/gateway/oauth-cli.test.mjs \
  tests/gateway/forward-auth-adapter.test.mjs tests/gateway/fleet-bind-auth.test.mjs \
  tests/ingress/local-action-auth.test.mjs tests/release/registry-auth.test.mjs
```

Result: **78 pass / 0 fail** (duration ~3.1s).

## Live proof — static bearer (port 18901)

Gateway: `COMMANDER_BEARER_TOKEN_FILE` set, `COMMANDER_HOST=127.0.0.1`.

- `GET /healthz` → HTTP 200, `auth_required: true`,
  `status: degraded` (`native_execution_not_configured` — no `commanderd`
  binary on the laptop, expected; `execution_mode: compatibility`).
- `POST /mcp` initialize without token → **401**, `WWW-Authenticate: Bearer`.
- `POST /mcp` with wrong token → **401**.
- `POST /mcp` with valid token → **200**, `serverInfo.name =
  chefgroep-commander-gateway`, `Mcp-Session-Id` issued.
- `tools/list` with token + session → 8 tools (`machine.devices`,
  `machine.run`, `machine.job`, `machine.lease`, `machine.workspace`,
  `machine.service`, `machine.screenshot`, `machine.task`).
- `tools/list` reusing the session id **without** the token → **401**
  (per-request token revalidation).
- `tools/call machine.devices` with token → 200, structured inventory with
  `device_id: e2e-auth-verify`.

## Live proof — OAuth resource server (port 18902/18903)

No external IdP needed: a local CA (openssl), a loopback HTTPS JWKS endpoint
(`https://127.0.0.1:18910/keys`) and self-minted RS256 JWTs.
Config: `COMMANDER_OAUTH_RESOURCE=https://commander.example/mcp`,
`COMMANDER_OAUTH_AUTHORIZATION_SERVER=https://identity.example`,
`COMMANDER_OAUTH_PLANE=internal`, `COMMANDER_OAUTH_JWKS_URL` → local endpoint,
`NODE_EXTRA_CA_CERTS` → test CA.

- `GET /.well-known/oauth-protected-resource` → 200, advertises
  `authorization_servers`, `commander:read`/`commander:execute` scopes.
- `POST /mcp` without token → **401**, challenge
  `Bearer resource_metadata="https://commander.example/.well-known/oauth-protected-resource/mcp", error="invalid_token"`.
- Expired JWT → **401**. Wrong `aud` → **401**. Wrong `plane` → **401**.
  Garbage token → **401**.
- `commander:read` JWT → initialize **200** + session;
  `tools/call machine.devices` → **200**;
  `tools/call machine.run` → **403**,
  `error="insufficient_scope", scope="commander:read commander:execute"`.
- `commander:read commander:execute` JWT → `machine.run` passes authz:
  - default `sandboxed` exec policy → RPC `-32003 POLICY_DENIED`
    (`process.exec:sandboxed` cannot install OS isolation without
    `commanderd` — fail closed, correct);
  - `COMMANDER_EXEC_POLICY_CLASS=trusted` (deliberate operator opt-in) →
    `machine.run` **executed**: `status: exited`, `exit_code: 0`,
    `stdout: verify-ok`, `job_id: job_141ff6549311a1622d317f5188154faa`,
    `audit_id` present.
- The OAuth principal (`oauth:["internal","e2e-oauth-user"]`) reached the
  policy layer — visible verbatim in the POLICY_DENIED message — proving
  principal-to-capability resolution, not just token gating.

## Live proof — forward-auth / remote hop (ports 18904–18906)

Three gateways: device `dev_fleet_b` (18904, bearer `T_B`), hub `e2e-hub`
(18905, caller bearer `T_A`, `COMMANDER_DEVICE_ROUTES={"dev_fleet_b":"http://127.0.0.1:18904"}`, `COMMANDER_ROUTE_BEARER_TOKEN_FILE=T_B`),
hub `e2e-hub2` (18906, same but route token = wrong token).

- Caller → hub 18905 with `T_A`: `machine.run` on `dev_fleet_b` → forwarded
  to 18904 with the route bearer → `exit_code: 0`, `stdout: verify-ok`,
  `device_id: dev_fleet_b`, `job_id` returned. **Two-hop auth works.**
- Caller → hub 18906 (wrong route token): remote init fails
  `HTTP 401` → JSON-RPC `-32002 REMOTE_DEVICE_UNAVAILABLE`. **Fails closed.**
- Direct `POST /mcp` to 18904 without token → **401**: the device gateway
  authenticates the hop itself; hub reachability is not authority.

## Live proof — fleet bind (port 18907, attempted)

`COMMANDER_FLEET_HOST=172.30.1.101` (LAN) without any auth config →
CLI refuses before listen, exit 1:
`REMOTE_BIND_AUTH_REQUIRED` — "A network address is not an identity."
Nothing bound. Combined with the unit tests (non-loopback + bearer accepts,
loopback stays optional-auth), the bind boundary is enforced.

## Gaps / caveats

- `execution_mode: compatibility` everywhere: no `commanderd` binary exists on
  this laptop (no local Rust builds, per AGENTS.md). Native-mode auth behavior
  is unchanged code but was not re-proven here.
- `machine.run` under the default `sandboxed` policy is correctly denied
  without `commanderd`; the successful exec used the documented `trusted`
  opt-in on a disposable loopback instance.
- OAuth **introspection** path not exercised live (JWKS path was); covered by
  unit tests including cache, revocation and fail-closed transport cases.
- The OAuth client/authorization-code flow against a real IdP is out of scope:
  the gateway is the resource server; discovery + bearer validation are proven.
- Forward-auth anonymous/missing-identity edge cases are unit-test evidence;
  the live hop covers the per-route bearer contract end to end.
- Positive non-loopback bind (with token) is unit-tested; only the negative
  was proven live to keep the laptop surface loopback-only.

## Conclusion

**JA — auth is fully integrated in the gateway.** Every enforcement layer was
proven against a live listen socket: static bearer admission + per-request
revalidation, OAuth RS256 discovery/validation/scope-to-tool enforcement with
real principal propagation into policy, per-route bearer on remote device hops
with fail-closed behavior, and refuse-to-bind on unauthenticated non-loopback.
No source changes were needed; findings are evidence, not defects.
