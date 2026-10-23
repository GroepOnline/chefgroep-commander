# Cua Spaces MCP: opt-in driver transport

Commander already has `CuaComputerExtension` for capability-gated and user-attested GUI observation/input. This additional transport speaks the documented `cua-spacesd` Streamable HTTP `/mcp` interface. It is **transport only**, not an automatic login/session grant.

Configuration for a *pre-existing*, approved `cua-spacesd` instance:

```text
COMMANDER_CUA_SPACES_MCP=1
COMMANDER_CUA_SPACES_MCP_URL=https://<approved-private-host>/mcp
COMMANDER_CUA_SPACES_APPROVED_HOSTS=<approved-private-host>
COMMANDER_CUA_SPACES_BEARER_FILE=/path/to/private/service-owned-token
```

The service bearer must be held in an absolute, regular, non-symlinked private file (no group/other permissions on Unix), and is never returned by the client. HTTP is allowed only on loopback. Remote MCP endpoints must use HTTPS and be in an exact hostname (or host:port) allowlist. A bare hostname entry only authorizes the protocol default port (443 for HTTPS); non-default ports need an explicit host:port entry. Redirects and arbitrary destination URLs are rejected. The constructor never creates or starts any service, VM, agent, desktop session, or stored login.

`createCuaSpacesMcpClient()` constructs the offline transport. Explicitly call `await client.connect()` to initialize MCP `2025-06-18`, verify `serverInfo.name === 'cua-driver'` and discover five expected tool names. Only then may the operator inject it into `new CuaComputerExtension({ targetId, mcpClient: client, authorize, verifySession })`. The two callbacks remain mandatory, externally owned by the trusted Commander operator. Any desktop input is still checked by the existing CUA window snapshot, caller consent, and capability policy.

The transport is bound to one active `Mcp-Session-Id`; session expiration or failed commands do not cause a retry. `await client.close()` requests deletion of the one MCP session. No generic `run_script`, Teleport, profile migration, machine takeover, or blanket CUA grant is supported.

Streamable HTTP responses are accepted exactly as one JSON-RPC document: either an `application/json` body or the documented single response wrapped in a `text/event-stream` payload (one event, optionally split across `data:` lines). SSE `event:`/`id:`/`retry:` metadata is ignored, comments are tolerated, and a long-lived stream, chat stream, multiple responses per POST or an unknown SSE field is refused as an out-of-spec response.

**Upstream license boundary:** `trycua/cua`'s Cua Driver is MIT, but `cua-spacesd`/Cua Spaces is FSL-1.1-MIT; this adapter vendors no FSL or AGPL implementation. Optional perception extension is excluded. Networked/proprietary deployment needs a separate license review.

**Evidence:** `node --test tests/targets/cua-spaces-mcp.test.mjs` exercises mocked MCP connections and an attested CUA wrapper. It is not proof of a real GUI session, legitimate human approval, or production desktop input.
