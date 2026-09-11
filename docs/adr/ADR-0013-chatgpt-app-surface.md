# ADR-0013: Optional ChatGPT MCP App surface

Status: accepted
Date: 2026-09-11

## Decision

Expose an optional, first-party MCP Apps resource from the existing gateway.
`COMMANDER_APP_UI=1` requires gateway bearer authentication. It adds one
read-only `machine.workspace.inspect` tool whose implementation delegates to
`machine.workspace` with the fixed `inspect` action. Existing device routing,
filesystem policy and error handling remain authoritative. No second execution
backend or model service is introduced.

The inline widget shows explicit device identity, workspace root, commit, dirty
state and fingerprint. Refresh calls the same read-only tool through the MCP
Apps host bridge. It never sends credentials or contacts the gateway directly.
All assets are inline; resource CSP permits no external network or asset origins.
A deployment may provide a validated HTTPS widget origin for public submission.

Existing mixed read/write tools retain their schemas and receive conservative
safety annotations. They cannot be advertised as read-only merely because their
default action reads state. Annotations do not grant execution authority.

## Acceptance boundary

Protocol tests prove authenticated resource discovery/read, strict read-only
arguments, policy rejection, device routing and real workspace identification.
Widget tests prove bridge initialization, result rendering, safe text insertion,
refresh and error handling. These tests do not prove ChatGPT account attachment
or public submission. Issue #55 stays open until the real ChatGPT flow is tested.

Current official documentation uses the Plugins namespace. The existing MCP
transport is extended in place using the standard fields and the vanilla bridge
pattern in the official quickstart; its unrelated todo backend is not copied.

- https://developers.openai.com/plugins/build/mcp-server
- https://developers.openai.com/plugins/build/chatgpt-ui
- https://developers.openai.com/plugins/build/app-quickstart
- https://developers.openai.com/plugins/reference
- https://developers.openai.com/plugins/plan/tools
- https://developers.openai.com/plugins/deploy/submission

## Git inspection safety and compatibility

Read-only inspection cannot run repo-configured clean/process programs. The
shared inspector fails closed on effective filter definitions (including global
LFS config) and tracked gitlinks, with explicit errors. It does not silently
change filter normalization or ignore submodule state. Git receives an environment
allowlist and disabled fsmonitor/optional locks. Git administrative metadata must
remain trusted and stable while the call runs; adversarial config races require
an OS isolation or immutable metadata design beyond this adapter.

The safe read-only alias forwards the new canonical `inspect` action to remote
gateways. Older targets reject it before workspace inspection. It never falls
back to legacy `identify`, because an older target cannot establish the new
Git execution restrictions. Upgrade the target before using the app inspector.
