# Commander remote MCP — Cloudflare + ChefGroep Auth JWT (17 October 2026)

**State:** Remote Streamable HTTP working; bearer-authenticated MCP initialize
and tools/list verified through the public Cloudflare hostname. OAuth resource
discovery verified, but an interactive ChatGPT OAuth account grant is not yet
end-to-end verified. This is a **canary**, not a production release promotion.

## Active data path

1. Remote MCP client -> `https://commander-dev.chefgroep.online/mcp`.
2. Cloudflare Tunnel `agent-control-plane` (ID
   `5028fcee-14d8-4edc-a56f-5d7c4fbd497b`) on **jan** -> loopback
   `127.0.0.1:18795`. Ingress configuration version was **6** after cutover.
3. User unit `chefgroep-commander-v033-canary.service` -> Commander
   v0.3.3, artifact source
   `ff8f6a11a318b48fcf66c2859e56a5d80b25bb50`, device
   `dev_085ed7068dcc56647f85aa9850cd89ac`, scoped workspace/job state.
4. Gateway enforces existing bearer authentication or JWT resource-token
   verification. Its trusted issuer is
   `https://chefgroep-auth-development.divine-salad-6a18.workers.dev`.
5. Issuer's `/.well-known/jwks.json` supplies RS256 public keys. It
   already registers the *exact* resource
   `https://commander-dev.chefgroep.online/mcp` with Commander read/execute
   scopes. No introspection service credential is needed in this mode.

Gateway runtime settings are a private, nonsecret systemd drop-in:

`~/.config/systemd/user/chefgroep-commander-v033-canary.service.d/10-oauth-jwks.conf`

- `COMMANDER_OAUTH_RESOURCE=https://commander-dev.chefgroep.online/mcp`
- `COMMANDER_OAUTH_AUTHORIZATION_SERVER=https://chefgroep-auth-development.divine-salad-6a18.workers.dev`
- `COMMANDER_OAUTH_JWKS_URL=https://chefgroep-auth-development.divine-salad-6a18.workers.dev/.well-known/jwks.json`
- `COMMANDER_OAUTH_PLANE=internal`

**Do not** set `COMMANDER_OAUTH_INTROSPECTION_URL` or
`COMMANDER_OAUTH_SERVICE_TOKEN_FILE` alongside JWKS. Preserve
`COMMANDER_BEARER_TOKEN_FILE` for existing machine callers. The existing
v0.2.4 public gateway still listens on Jan loopback `18794`; this cutover did
not modify that user unit or the vendor Desktop Commander service.

## Repeatable verification

From an external host, without any credentials:

```sh
npm run verify:remote-mcp -- https://commander-dev.chefgroep.online/mcp
```

Expected: health **200**, OAuth protected-resource discovery **200** at root
and `/mcp`, issuer discovery + PKCE S256, and **401** with
`WWW-Authenticate: Bearer resource_metadata=...` for anonymous initialize.

For an *explicitly authorized* local bearer stored in a mode-0600 file:

```sh
npm run verify:remote-mcp -- https://commander-dev.chefgroep.online/mcp --token-file /private/path/to/bearer
```

Additionally checks authenticated `initialize` and session-scoped
`tools/list`. The verifier never prints token material. The 2026-10-17
Jan->Cloudflare public canary smoke obtained HTTP 200 on both calls and eight
tools (machine.run, machine.job, machine.lease, machine.workspace,
machine.service, machine.screenshot, machine.task,
machine.workspace.inspect).

## Rollback

Restore only the `commander-dev.chefgroep.online` ingress service in
`agent-control-plane` from `http://127.0.0.1:18795` to
`http://127.0.0.1:18794`; leave all other tunnel ingress rules, DNS records
and Access policies alone. Recheck `/healthz` and `/mcp` denial. To withdraw
JWT admission from the canary, remove only its
`10-oauth-jwks.conf` drop-in, reload user systemd and restart the canary.
This returns it to bearer-only admission. No underlying local gateway or
desktop service needs to be stopped.

## Pending acceptance boundaries

- **ChatGPT user grant**: register the remote MCP URL as a ChatGPT custom
  MCP connection and complete interactive PKCE login with the registered
  ChatGPT client metadata. OAuth discovery is verified, but no human login or
  live OAuth token exchange was exercised in this cutover.
- **Fleet routing**: `remote_routes=0` on the current public gateway.
  Explicit remote device enrollment is required before making claims of
  multi-device execution; never infer routes from Tailscale addresses.
- **Operator UI**: Cloudflare bot protection blocks non-browser GET requests
  to `/`, `/connect`, `/app`, and `/oauth/client.json` (403 from curl).
  MCP and OAuth discovery paths have precise existing skip rules. Do not
  disable managed WAF/bot protections globally to remove this restriction.
- **Alternate OpenAI Secure MCP Tunnel**: the existing laptop
  `tunnel-client` profile `web-broker` serves a *different* workload and
  fails `doctor` because its `CONTROL_PLANE_API_KEY` environment reference
  is missing. Do not reuse or mutate it for Commander. Cloudflare + JWT OAuth
  is the functional primary transport; a dedicated OpenAI tunnel would need
  an independent runtime profile and credential.
- **Source/release drift**: live canary v0.3.3 is separately pinned from
  GitHub `main` and from the legacy v0.2.4 release. Do not describe this
  change as a merged release, or relink the `current` release symlink.


## Recovery update (2026-10-29): OAuth ES256 and canary service

The historical RS256 observation above is no longer current. The ChefGroep
Auth development issuer now advertises an ES256/P-256 JWKS key; the original
Commander v0.3.3 gateway verified RS256 only. The Auth production issuers
also advertise ES256, but they do not currently expose the same Commander
scopes, so the canary issuer must not be changed blindly.

On 29 October the public canary returned HTTP 502. On jan, the user unit
chefgroep-commander-v033-canary.service was inactive and disabled, and
port 18795 was closed. Its previous OAuth JWKS drop-in had been moved to
the user-unit archive-20261024 folder; why it was archived is unknown.
Starting the old service restored health but left OAuth metadata at 404.

The recovery uses a reversible overlay at
~/.local/share/chefgroep-commander/canaries/20261029-es256. Only
packages/gateway/src/jwt.mjs and oauth.mjs differ from the pinned
20261017-v033 runtime. The systemd user-unit drop-in
chefgroep-commander-v033-canary.service.d/20-hotfix-es256.conf selects
this overlay and restores the development issuer, resource, JWKS URL and
internal plane. The original bearer credential remains unchanged.
The service is enabled and active with user linger. Tunnel and DNS
configuration were not modified. This is a local runtime hotfix, not
a published or merged release.

Verification: failing ES256 regression became green; all 35 targeted
OAuth/JWT tests passed; the deployed overlay passed 9 dedicated tests;
the public remote MCP verifier passed OAuth discovery, anonymous denial,
and bearer-authenticated initialize/tools-list (8 tools). Public
health 200, OAuth protected-resource metadata 200 and MCP 401 were
independently verified from jan, joep and weg54.

Still unverified: an interactive ChatGPT PKCE authorization, consent and
token exchange, a live issued OAuth token, and fleet routing. The
gateway currently reports remote_routes=0.

Rollback: move or remove only the new 20-hotfix-es256.conf drop-in;
systemctl --user daemon-reload; restart the canary unit. That returns
the original pinned bearer-only state. Preserve the overlay until a
verified release containing the ES256 fix is deployed.
