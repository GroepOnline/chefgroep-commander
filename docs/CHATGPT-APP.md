# Commander in ChatGPT

The existing Streamable HTTP gateway has an optional MCP Apps workspace view.
The workspace card shows the selected device, workspace root, commit, dirty state
and fingerprint. The devices card shows the gateway's known inventory and route
eligibility. Each card refreshes only its associated read-only tool. The same tools
remain usable from clients that do not render UI.

## Actual ChatGPT web acceptance

This document describes a **supported source contract**, not evidence that a human has successfully connected from an ordinary ChatGPT web conversation. The required ladder is: (1) verified HTTPS origin and OAuth protected-resource metadata, (2) matching issuer, signature verification (JWKS or the configured introspection path), audience and token scope, (3) authenticated MCP initialize/tool discovery, (4) explicit-device workspace inspection and bounded effect, (5) **real ChatGPT web consent, tool run, result, revoke and denied follow-up**. Record each layer against the exact source/runtime identity. A local mock, URL returning 200, advertised tool list or generated plugin package is not layer (5).

Current work is tracked by [#55](https://github.com/GroepOnline/chefgroep-commander/issues/55), [#191](https://github.com/GroepOnline/chefgroep-commander/issues/191) and registered app-ID normalization [PR #223](https://github.com/GroepOnline/chefgroep-commander/pull/223). Consult their **live** statuses. End-to-end runbook: [Commander Operations](COMMANDER-OPERATIONS.md). Product UI behavior: [Product Experience](PRODUCT-EXPERIENCE.md).

## No browser setup URL

A registered MCP URL is a protocol endpoint, not an installation or browser
setup link. A ChatGPT development app can have a website and an MCP URL but
still offer no browser setup URL. Neither packaging nor publishing that
development binding changes its hostname, runs OAuth consent, or admits a
production resource. The operator console at `/app` is a separate browser
surface, not a ChatGPT connector setup page.

For a cutover, verify the approved production hostname resolves and serves
the gateway, the anonymous MCP challenge points to its own protected-resource
metadata, and **both** that resource and the expected production issuer
advertise `commander:read`. A successful development probe cannot substitute
for these checks. Only then update the existing app binding through its owner,
test consent and one read-only `machine.devices` call in ordinary ChatGPT web,
and verify revocation denies the next call before broader distribution.
See [the resource contract](ops/chefgroep-auth-commander-resource.md).

## One ChatGPT connection, multiple Commander devices

The ChatGPT integration terminates at the **central Commander gateway**, not at
a particular device or at the host running the gateway. Call the read-only
`machine.devices` MCP tool after authentication to discover the device IDs
known to that gateway, then require an **explicit** `device_id` for subsequent
`machine.run`, `machine.workspace`, and other device operations. The gateway
preserves routing, policy, capability checks and downstream session isolation.

The tool reports the local gateway device and configured remote routes with
the recorded health/lifecycle and `route_eligibility` (`eligible`,
`ineligible`, `unverified`, `not_routed` or `local`). Eligibility is
an inventory decision, **not** a successful live probe or an execution grant.
Unknown registration never becomes a healthy device. Neither route URLs nor
credentials are returned. No remote calls occur during discovery.

The same inventory projection feeds the authenticated operator console at
`/app`. Its devices view is still **read-only**; selecting a machine in the
website and binding that choice to a ChatGPT OAuth session is separate,
unimplemented acceptance work. The OpenAI Secure MCP Tunnel and Cloudflare
HTTPS OAuth ingress are interchangeable paths to the **same gateway**, not
separate device-specific backends.

## Enable the first-party app surface

On the existing approved gateway deployment, set:

```text
COMMANDER_APP_UI=1
COMMANDER_BEARER_TOKEN_FILE=<existing-private-token-file>
```

Configure bearer or OAuth authentication before exposing the app deployment.
`COMMANDER_APP_UI=1` enables the view; it does not enforce authentication.
Unauthenticated loopback deployments retain their separate contract. The widget
never receives that token. Its only I/O is the host MCP Apps bridge. All assets
are inline and its declared CSP allows no external connections or assets.

For public UI submission, also set `COMMANDER_APP_DOMAIN` to the dedicated
HTTPS origin assigned to this plugin. Credentials, paths, queries and fragments
are rejected. Omit it for host-default sandboxing during private development.
Do not invent a public domain or claim an endpoint is deployed from this example.

## Tool contract

`machine.workspace.inspect` accepts only `device_id` and `root`. It delegates to
canonical `machine.workspace` with `action: inspect`; it cannot claim a lease,
patch a file or select a different action. It uses the same filesystem policy
and explicit remote-device router as normal workspace operations. Its output
schema lists only the workspace identity fields. It carries read-only,
non-destructive, bounded-world and idempotent annotations.

Git workspace inspection disables repository fsmonitor hooks and optional index
refreshes, so a read-only request cannot execute a configured fsmonitor program. Effective clean/process filter configuration is rejected with
`WORKSPACE_UNSAFE_GIT_CONFIG`, including global Git LFS filter configuration.
Tracked submodules are rejected with `WORKSPACE_UNSUPPORTED_SUBMODULES`, rather
than silently ignoring their dirty state or invoking nested Git configuration.
Git child processes receive only a minimal environment, not service secrets or
ambient Git routing overrides. This assumes Git administrative metadata remains
trusted and stable during inspection; it is not OS isolation against concurrent
adversarial config changes. These explicit restrictions currently also apply to
the shared canonical workspace inspector.

The existing mixed-mode tools keep their names and schemas. Their annotations
remain conservative across every available action. Mutation still goes through
normal Commander capabilities, owner leases, fingerprints and task budgets.

The resources are `ui://commander/workspace-v1.html` and
`ui://commander/devices-v1.html`, both with MIME type
`text/html;profile=mcp-app`. Initialization advertises resources only while the
feature is enabled. Resource reads pass through normal MCP authentication and
accept only the registered URI. No filesystem resource URI is resolved.

### MCP Apps bridge lifecycle

Both standalone views negotiate UI protocol `2026-01-26` before enabling
interaction. The host must positively advertise the `serverTools` capability;
absence leaves the original tool result usable but disables refresh. Unknown
protocol versions keep the conversation fallback. Host requests and app replies
use separate ID spaces: a host request never settles an app request even if their
IDs collide. Parent-frame identity is checked before accepting messages.

The `ui/resource-teardown` request is acknowledged after pending request timers
are cleared, pending calls rejected and controls disabled. `pagehide` performs
the same cleanup without an unsolicited response. Late replies cannot revive the
view. Host theme and finite, non-negative safe-area insets update dynamically;
long device IDs wrap inside the mobile inventory table.

The bundled `commander-connect` capability reference covers all eight base tools,
the optional workspace inspector and two target tools, both UI resources, and
the separate browser WebMCP route. These are source contracts; live deployment,
account consent and real-host visual acceptance still require their own evidence.
The focused regression suite is `tests/gateway/app-bridge-lifecycle.test.mjs`.

Primary protocol reference:
https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx

## Package a configured endpoint

Generate a portable plugin package for an already approved HTTPS ingress:

```bash
node scripts/package-chatgpt-plugin.mjs \
  --mcp-url https://YOUR_APPROVED_HOST/mcp \
  --out /existing/parent/commander-plugin
```

For a direct OpenAI DCR configuration, use the opt-in `--oauth-dcr
--oauth-metadata-stdin` variant documented in
[the ChefAuth resource runbook](ops/chefgroep-auth-commander-resource.md).
It validates the exact resource/issuer and requests only `commander:read`
by default. It is separate from the existing registered Marketplace app
and is not proof of account registration, user consent or invocation.

The output directory must not already exist. The package includes portable
`plugin.json`, `mcp.json` and a Codex compatibility manifest, without credentials,
hooks or vendor endpoints. Its version follows the source package; generating
it is not release publication, installation, authentication or submission.

## ChatGPT Sites hosted path

As of 2026-10-01, OpenAI supports hosting an MCP server on a ChatGPT Site and
creating an associated plugin from that Site. Prefer this path for the private
Commander ChatGPT alpha because it removes a ChatGPT-specific hosting dependency
without moving Commander policy, device routing, leases, budgets or audit state
into Sites.

The repo includes `integrations/chatgpt-sites-commander`, generated from the
official `@openai/create-sites` scaffold. Its `/mcp` route is a thin server-side
proxy to the existing governed Commander gateway. Configure the Site runtime
with `COMMANDER_UPSTREAM_MCP_URL` and the hosted secret
`COMMANDER_UPSTREAM_AUTHORIZATION`; never put the bearer in source,
`.openai/hosting.json`, the plugin package or browser-visible code.

While that bridge uses one upstream service identity, keep both the Site and its
plugin owner-only. Do not share it to a workspace or publicly: every recipient
would otherwise act through the same Commander principal. Team/public rollout
requires per-user authorization at the Commander boundary. Business and
Enterprise can share Site-hosted plugins when workspace permissions and Site
access are configured; personal/Pro Site-hosted plugins cannot currently be
directly shared with other ChatGPT users.

Sites is a gradual rollout. Build and local verification do not prove that the
account can create/publish the Site. The Site owner must perform the first
publish; save and inspect a version before deployment because every Sites
deployment URL is a production deployment.

The package also carries ten curated first-party skills under `skills/`:
workspace ownership, bounded files, typed execution, jobs/services, agent tasks,
optional targets, consent-bound screenshots, release acceptance, WebMCP and guided
ChatGPT connection. They use advertised Commander schemas, explicit device selection
and the existing capability/lease/fingerprint boundaries; no vendor skill or
workstation path is copied. The portable manifest has current `extensions.com.openai`
presentation, plus a Codex compatibility manifest with relative MCP/skill paths.
Optionally supply `COMMANDER_OPENAI_APP_ID` with the real registered
`plugin_asdk_app_...` ID from ChatGPT or its canonical `asdk_app_...` ID.
The generator strips the `plugin_` wrapper before writing `.app.json`, as required
by the registered server ID schema; it never invents, registers or verifies a
ChatGPT account connection. A generated `README.md`
lists the packaged files, the validated endpoint URL and package version, and
installation plus connect-acceptance steps; it states that the package is generated
but not submitted, deployed or accepted, and it never contains credentials.

### MCP protocol version negotiation

The Streamable HTTP `initialize` handshake answers the client's requested
`protocolVersion` when the gateway supports it. Supported versions, newest
first: `2025-11-25` (observed on the real ChatGPT client, recorded in the
chefgroep-auth evidence note `docs/evidence/chatgpt-protocol-proof-2026-09-11.md`)
and `2025-06-18` (the previous fixed constant). A missing or unknown version
still receives `2025-06-18`, exactly as before. Negotiation binds the session and subsequent HTTP response headers; remote
hops independently negotiate their own MCP protocol version. This is not live ChatGPT verification — connection,
consent and execution evidence remain tracked under issue #55. See
[ADR-0015](adr/ADR-0015-optional-oauth-introspection.md) for the OAuth
resource-server side of the same contract.

## Browser WebMCP (separate from remote MCP)

On the authenticated operator page, a supporting browser's
`document.modelContext` discovers `commander_operator_snapshot`. It invokes the
same refresh controller and cookie-authenticated same-origin snapshot API as the
visible UI. No command, arbitrary URL, credential or mutation argument is accepted.
Stale, unauthorized and disposed state never returns the previous snapshot.
No cross-origin exposure or alternative authentication implementation is added.
Registration is feature-detected and optional; unsupported browsers keep the normal UI.

This is browser-scoped WebMCP, not Streamable HTTP `/mcp`, an Apps SDK resource or
proof of ChatGPT attachment. Tests of a mock API prove only registration/lifecycle
contracts; native browser API acceptance remains a separate live check. Reference:
https://developer.chrome.com/docs/ai/webmcp/imperative-api (retrieved 2026-10-01).

## Optional Sites bridge

`integrations/chatgpt-sites-commander` contains an optional server-side `/mcp`
proxy to the existing Commander gateway. It does not own policy, device routing,
leases, budgets, or audit state. See its [configuration and security contract](../integrations/chatgpt-sites-commander/README.md).

The bridge requires separate caller authentication before it uses the configured
upstream service identity. Keep both the Site and its plugin owner-only. Shared
deployment requires per-user authorization at the Commander boundary, not a shared
bridge credential. Never put either credential in browser code, hosting metadata,
source control, or a plugin package.

Local source tests do not prove Sites account availability, hosted secret delivery,
caller-authentication compatibility, or a working ChatGPT connection. Those remain
deployment acceptance checks. This bridge does not replace the direct OAuth path
or authorize a Site publication.

## Private ChatGPT connection and acceptance

The Sites path above is preferred for the private alpha. Developer Mode and a
private Secure MCP Tunnel remain valid fallbacks where Sites is unavailable.
Configure gateway bearer delivery at the trusted ingress. Do not label a
protected service `noauth` or put bearer values in a plugin package. For direct
public per-user access, implement and verify the documented OAuth 2.1 path before
claiming public readiness. The gateway's optional OAuth introspection adapter is
available; a static bearer deployment does not become OAuth by enabling the app
view. See [ADR-0015](adr/ADR-0015-optional-oauth-introspection.md) and
[gateway configuration](../packages/gateway/README.md).

An OAuth deployment sets `COMMANDER_OAUTH_RESOURCE`,
`COMMANDER_OAUTH_AUTHORIZATION_SERVER`, `COMMANDER_OAUTH_INTROSPECTION_URL`,
`COMMANDER_OAUTH_SERVICE_TOKEN_FILE` and `COMMANDER_OAUTH_PLANE`. The resource
URL identifies this gateway; the issuer owns human login, consent and grants.
These are deployment settings, not required ChefGroep dependencies. Keep the
resource-server credential in a private file and out of plugin packages.

Use a separate service identity, workspace and jobs directory for an operator
alpha. `COMMANDER_ALLOWED_DIRS` is filesystem API policy, not an OS sandbox for
shell commands. OAuth session binding also does not provide tenant isolation
for shared durable jobs or workspaces. Admit only the operators intended for
that deployment until stronger ownership policy is implemented.

Persisting configuration and ledgers does not make arbitrary live executions
reattachable. Native jobs still belong to their running supervisor; a supervisor
restart reconciles non-reattachable jobs as lost. A separately owned Herdr server
can retain its own PTYs while Commander reconnects, but this does not prove live
shell survival across a Herdr-server restart or host reboot. Service definitions
and explicit checkpoints supply restart behavior for workloads that need it.

Run the protocol canary against the approved loopback gateway first (the token
is read from `COMMANDER_MCP_TOKEN`, never a CLI argument):

```bash
node scripts/chatgpt-app-canary.mjs \
  --url http://127.0.0.1:18791/mcp --device-id DEVICE_ID \
  --root /dedicated/workspace --out /evidence/new-app-canary.json
```

The artifact explicitly sets `chatgpt_attachment_verified: false`; it records
the resource digest and workspace fingerprint, not private file contents.
Then, in an ordinary ChatGPT conversation with the Commander plugin selected:

1. Ask to inspect the explicitly named device and workspace. Confirm the card
   matches a direct Commander result and a real workspace change appears on refresh.
2. Ask for a path outside the capability scope; confirm denial and no file changes.
3. Where the plan/workspace allows writes, request one bounded workspace change.
   Confirm ChatGPT approval and Commander lease/fingerprint policy both apply.
4. Record the connection/ingress, source and activated-release SHA, observation
   time and actual results. Do not record credentials or raw terminal output.

Issue #55 stays open until this real ChatGPT flow is evidenced. Protocol and
widget tests cannot establish account feature availability or plugin selection.
Issue #57's installed-agent HTTP/stdio canary remains separate.

## Direct external MCP submission

For the non-Sites path, OpenAI requires a stable publicly reachable HTTPS MCP
endpoint, domain ownership verification, publisher verification, accurate tool
annotations, privacy/support information and a dedicated UI origin/CSP. Submit
through the portal's **With MCP** path, test the deployed endpoint, and publish
only after approval. These operator prerequisites are not fabricated by the
package generator. The private Sites bridge above is not a shortcut for sharing
a single Commander service identity with multiple users.

Current sources (retrieved 2026-10-01):

- https://help.openai.com/en/articles/20001547-hosting-a-plugin-with-chatgpt-sites
- https://learn.chatgpt.com/docs/sites
- https://github.com/openai/sites
- https://developers.openai.com/plugins/build/mcp-server
- https://developers.openai.com/plugins/build/chatgpt-ui
- https://developers.openai.com/plugins/build/app-quickstart
- https://developers.openai.com/plugins/reference
- https://developers.openai.com/plugins/build/plugins
- https://developers.openai.com/plugins/deploy/submission

## Developer verification

`npm run test:app` runs the focused protocol, widget, package and local-preflight
checks after verifying runtime capabilities. The normal CI suite includes these
files automatically. It also owns full Node, Rust, security and artifact gates.

The widget was exercised in the existing Lightpanda browser using a temporary
loopback host fixture: standard bridge initialization rendered the workspace;
Refresh called only `machine.workspace.inspect` and changed Clean to
Uncommitted changes. Lightpanda required the fixture to populate the iframe with
`document.write` because its `srcdoc` loading did not run. This is browser bridge
behavior evidence, not a ChatGPT attachment or pixel-accurate rendering claim.

The safe read-only alias forwards the new canonical `inspect` action to remote
gateways. Older targets reject it before workspace inspection. It never falls
back to legacy `identify`, because an older target cannot establish the new
Git execution restrictions. Upgrade the target before using the app inspector.
