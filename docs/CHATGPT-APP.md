# Commander in ChatGPT

The existing Streamable HTTP gateway has an optional MCP Apps workspace view.
The inline card shows the selected device, workspace root, commit, dirty state
and fingerprint. Refresh performs a read-only inspection. The same tools remain
usable from clients that do not render UI.

## Actual ChatGPT web acceptance

This document describes a **supported source contract**, not evidence that a human has successfully connected from an ordinary ChatGPT web conversation. The required ladder is: (1) verified HTTPS origin and OAuth protected-resource metadata, (2) matching issuer, signature verification (JWKS or the configured introspection path), audience and token scope, (3) authenticated MCP initialize/tool discovery, (4) explicit-device workspace inspection and bounded effect, (5) **real ChatGPT web consent, tool run, result, revoke and denied follow-up**. Record each layer against the exact source/runtime identity. A local mock, URL returning 200, advertised tool list or generated plugin package is not layer (5).

Current work is tracked by [#55](https://github.com/GroepOnline/chefgroep-commander/issues/55), [#191](https://github.com/GroepOnline/chefgroep-commander/issues/191) and registered app-ID normalization [PR #223](https://github.com/GroepOnline/chefgroep-commander/pull/223). Consult their **live** statuses. End-to-end runbook: [Commander Operations](COMMANDER-OPERATIONS.md). Product UI behavior: [Product Experience](PRODUCT-EXPERIENCE.md).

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

The resource is `ui://commander/workspace-v1.html` with MIME type
`text/html;profile=mcp-app`. Initialization advertises resources only while the
feature is enabled. Resource reads pass through normal MCP authentication and
accept only the registered URI. No filesystem resource URI is resolved.

## Package a configured endpoint

Generate a portable plugin package for an already approved HTTPS ingress:

```bash
node scripts/package-chatgpt-plugin.mjs \
  --mcp-url https://YOUR_APPROVED_HOST/mcp \
  --out /existing/parent/commander-plugin
```

The output directory must not already exist. The package includes portable
`plugin.json`, `mcp.json` and a Codex compatibility manifest, without credentials,
hooks or vendor endpoints. Its version follows the source package; generating
it is not release publication, installation, authentication or submission.

For the optional ChatGPT Sites bridge and its owner-only limitations, see
[Optional Sites bridge](#optional-sites-bridge). Packaging alone does not deploy
or connect that bridge.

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

For [public plugin submission](https://developers.openai.com/plugins/deploy/submission),
build a separate ZIP without app references (including `.app.json`) or lifecycle
hooks. Set up the remote MCP server in the review dashboard. A private install,
a Codex compatibility bundle, and directory approval are distinct outcomes.

### MCP protocol version negotiation

The gateway's legacy Streamable HTTP handshake supports `2025-11-25`,
`2025-06-18`, and `2025-03-26`. It returns the requested supported version or
defaults to `2025-06-18` if it is absent or unsupported. The negotiated version
binds the session and subsequent HTTP response headers. Remote MCP hops
negotiate their own versions.

[MCP 2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28)
uses a stateless protocol and optional `server/discover`. Support for that
specification is not established by the legacy handshake. Keep legacy-client
compatibility and verify the newer protocol separately. None of the negotiated
versions proves live ChatGPT user consent or a successful tool run (issue #55).
See [ADR-0015](adr/ADR-0015-optional-oauth-introspection.md) for resource-server
authorization.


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

Use the [current private custom MCP plugin flow](https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt)
in a permitted workspace: Plugins → Add custom MCP server. Select the approved
authenticated HTTPS endpoint or private Secure MCP Tunnel. The current flow
does not require Developer Mode. Verify the actual workspace, installed plugin,
and authorized user separately from the gateway's OAuth behavior.

Prefer direct per-user OAuth for acceptance. Keep the optional Sites bridge
owner-only while it uses a shared upstream identity. Do not label a protected
service `noauth` or package a bearer token. A static bearer deployment does
not become OAuth by enabling the app view. See
[ADR-0015](adr/ADR-0015-optional-oauth-introspection.md) and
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
