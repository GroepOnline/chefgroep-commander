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

After `initialize` the client sends `notifications/initialized` and then carries the negotiated `MCP-Protocol-Version` header (plus `Mcp-Session-Id`) on every later request, including the initialized notification and the closing `DELETE`. The reported protocol version is retained as soon as the server returns it, so a cleanup `DELETE` still presents it even when identity attestation fails after a session was minted.

Each POST is answered with exactly one JSON-RPC response, either as an `application/json` body or inside a `text/event-stream` payload. On an SSE stream the adapter consumes a bounded number of server **notifications** (for example `notifications/progress`) that arrive before the response and then returns the response whose `id` matches the request. `event:`/`id:`/`retry:` metadata is ignored and comments are tolerated. It fails closed on unsolicited server requests (messages with both a `method` and an `id`), a second response, a response with a different `id`, an unknown SSE field, a stream that ends without a response, or any other content type. Notifications never grant permissions or become CUA commands.

Responses are read through a size budget (`maxResponseBytes`, default 64 MiB, accepted range 1 KiB to 512 MiB) so that high-resolution screenshots fit while an unbounded body still disconnects the client. `close()` treats `200/202/204`, `404` and `405` (server without explicit `DELETE` support) as a released session and clears the local session id; any other outcome keeps the id so an operator can retry the idempotent `DELETE` after checking remote state. Input is never replayed.

**Upstream license boundary:** `trycua/cua`'s Cua Driver is MIT, but `cua-spacesd`/Cua Spaces is FSL-1.1-MIT; this adapter vendors no FSL or AGPL implementation. Optional perception extension is excluded. Networked/proprietary deployment needs a separate license review.

**Evidence:** `node --test tests/targets/cua-spaces-mcp.test.mjs` exercises mocked MCP connections and an attested CUA wrapper. It is not proof of a real GUI session, legitimate human approval, or production desktop input.
