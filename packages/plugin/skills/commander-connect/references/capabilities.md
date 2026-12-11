# Commander connection and capability map

Use this map to select a workflow after discovering the authenticated gateway's
current tools and argument schemas. The table describes this source revision;
optional deployment configuration and a caller's policy can expose fewer tools.
Do not substitute a remembered schema for the connected server's contract.

## Advertised tool families

| Tool                        | Purpose and actions                                                                                                                                                                | Follow-up skill                          |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `machine.devices`           | Read registered device IDs, route eligibility and recorded health. It does not probe hosts or select a device.                                                                     | `commander-connect`                      |
| `machine.workspace.inspect` | Read-only git identity, root, head, dirty state and fingerprint. Present only with the MCP App surface enabled.                                                                    | `commander-workspace`                    |
| `machine.workspace`         | `identify`, `inspect`, `claim`, `renew`, `assert`, `release`, `read`, `list`, `search`, `patch`, `snapshot`, `revert`. Workspace ownership and fresh fingerprints govern mutation. | `commander-workspace`, `commander-files` |
| `machine.run`               | Execute typed `executable`/`argv` or an explicitly admitted shell command. Carry device identity and stable request/idempotency identities.                                        | `commander-execution`                    |
| `machine.job`               | `get`, `list`, `input`, `cancel` using stable device/session/job identities. PIDs are not route keys.                                                                              | `commander-jobs`                         |
| `machine.lease`             | `get`, `acquire`, `renew`, `release` a finite session/job owner lease. Workspace leases use `machine.workspace`.                                                                   | `commander-jobs`                         |
| `machine.service`           | `status`, `start`, `stop`, `restart`, `enable`, `disable`. Mutations plan by default and need explicit `apply: true`.                                                              | `commander-jobs`                         |
| `machine.task`              | `run`, `start`, `status`, `cancel` a bounded Cursor, Codex or Cline task. Use the selected device and an allowed workspace.                                                        | `commander-tasks`                        |
| `machine.screenshot`        | Consent-bound desktop capture with bounded optional image output and private artifact references.                                                                                  | `commander-desktop`                      |
| `target.prepare`            | Optional provider fabric: create a target with its provider/profile, owner, TTL and opaque secret references.                                                                      | `commander-targets`                      |
| `target.execute`            | Optional bounded execution in an already-created, caller-owned disposable SPACE target. Pass the unchanged target receipt.                                                         | `commander-targets`                      |

Release/installed-source checks use `commander-release`; they are not a new MCP
permission. `commander-webmcp` covers the separate browser operator snapshot.
The gateway does not advertise an MCP prompts API or arbitrary filesystem resources.
Do not invent these methods or interpret unsupported methods as network outages.

## Inline MCP Apps

| Tool                        | Advertised UI resource             | Interaction                                                                |
| --------------------------- | ---------------------------------- | -------------------------------------------------------------------------- |
| `machine.devices`           | `ui://commander/devices-v1.html`   | Read-only inventory and refresh through `machine.devices`.                 |
| `machine.workspace.inspect` | `ui://commander/workspace-v1.html` | Read-only workspace identity and refresh on the same explicit device/root. |

Both resources use `text/html;profile=mcp-app`, host theme and mobile safe areas,
a strict CSP with no external connections/assets, and a standard host bridge.
A view enables refresh only after protocol negotiation and advertised `serverTools`
support. Teardown or page removal clears pending requests. Opening a view never
changes authentication, capabilities, device selection or workspace ownership.

Tools without a view retain their structured and text result. `machine.workspace`
is mixed read/write; the narrower inspector is the read-only UI entrypoint.
Antigravity entrypoint metadata on the devices tool is a host presentation hint,
not separate execution authority or proof of a functioning Antigravity account.

## Diagnose the missing layer

| Observation                                | Next check                                                                                                                                                                                                                                               |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `401` or OAuth challenge                   | Verify the protected resource matches the gateway's resource identity and the authorization-server issuer matches its discovery metadata. Resource and issuer may use different origins; preserve the existing grant.                                    |
| Discovery succeeds; execution denied       | Check the requested action's scope and device/workspace policy. Do not route the request to another device or downgrade authentication.                                                                                                                  |
| Tool missing from `tools/list`             | Compare the live runtime source and enabled optional provider/App features. Refresh the existing connection after an authorized server change; do not create a duplicate app.                                                                            |
| Tool returns data; no inline card          | Check advertised UI metadata, resource read and host MCP Apps support. Use text/structured content while reporting UI acceptance separately.                                                                                                             |
| Card displays but refresh disabled         | Check `ui/initialize` protocol and the host's `serverTools` capability. The original tool result remains available in the conversation.                                                                                                                  |
| Recorded device appears but is unreachable | Inventory is last-known routing data. Use the selected device's harmless read to establish reachability; report the actual denial or transport failure.                                                                                                  |
| Tool timeout after an effect               | When a job_id was returned, read it with machine.job get on the same device/session. Retain the request_id for reconciliation; it is not a supported job lookup key. Without a known job, report the outcome as unknown and do not duplicate the effect. |

## Acceptance evidence

Record the existing connection identity, source/runtime identity when returned,
observation time, advertised tool/resource names and an authenticated gateway
read. For device-targeted work, include the explicit target and its harmless read. Add separate outcomes for resource retrieval, host handshake, refresh and
teardown when the intended host is available. Redact secrets and private contents.
Protocol fixtures prove source behavior; they do not prove account consent,
mobile rendering, a fleet rollout or successful revocation.

Source ownership: `packages/gateway/src/server.mjs`,
`packages/gateway/src/app-surface.mjs`, `packages/gateway/ui/`, and
`docs/CHATGPT-APP.md` in the same Commander source revision as this package.
