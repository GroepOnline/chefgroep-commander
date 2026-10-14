# API

The first-party network API is Streamable HTTP MCP at `/mcp`, with `/healthz` for diagnostics. The source gateway is loopback-only and can be placed behind separately approved ingress.

## Session lifecycle

`packages/gateway/src/server.mjs` advertises MCP protocol version **2025-06-18**. Send initialize without `Mcp-Session-Id`, retain the returned header and include it on subsequent requests. Authenticated sessions are bound to the initializing identity. Missing sessions return 400, unknown sessions 404 and identity mismatch 403.

POST handles JSON-RPC. GET returns an event-stream connection comment and ends; do not treat it as a durable job subscription. DELETE removes the transport session. Requests are bounded to 1,000,000 body bytes. OAuth protected-resource metadata is exposed only when OAuth is configured.

## Tool catalog

| Tool | Actions or purpose |
| --- | --- |
| machine.run | Literal executable/argv or permitted shell invocation; exit waiting in the current schema. |
| machine.job | get, list, input, cancel. |
| machine.lease | get, acquire, renew, release for session/job ownership. |
| machine.workspace | identify, inspect, claim, renew, assert, release, read, list, search, patch, snapshot, revert. |
| machine.service | status/start/stop/restart/enable/disable; mutation requires apply. |
| machine.screenshot | Trusted PNG capture, optionally with capped inline image. |
| machine.task | run/start/status/cancel an external supported agent. |
| target.prepare | Present only with a configured target fabric. |
| machine.workspace.inspect | Present only with the optional authenticated app surface. |

Machine tools carry explicit device_id. target.prepare is a provisioning request and has its own provider/name/profile/request identity requirements; it is not an existing-device execution call.

## Minimal read-only probe

After initialization, a catalog request is:

```json
{"jsonrpc":"2.0","id":"catalog-1","method":"tools/list","params":{}}
```

Use the advertised schema rather than inferring arguments from donor tools. `packages/protocol/schema/v1.json` defines result/domain data, while the catalog itself lives in the gateway server.

## Responses and failures

Execution returns bounded structured content with address, cursors and evidence references. Screenshot results have a distinct device-only schema. HTTP authentication failures and JSON-RPC tool failures are separate layers. `/healthz` returns HTTP 200 even when its JSON runtime state is unhealthy.

Sources: `packages/gateway/src/server.mjs`, `packages/gateway/src/oauth.mjs`, `packages/gateway/src/app-surface.mjs`.

See [transport](features/transport.md), [data models](reference/data-models.md) and [configuration](reference/configuration.md).
