# MCP session

A client starts a Streamable HTTP session with `initialize`, then lists the
machine.* catalog. This is the same path ChatGPT and Cursor use on `/mcp`.

## Sub-features

- `mcp-initialize` returns `chefgroep-commander-gateway` and a session id.
- `mcp-tools-list` returns the machine.* catalog names.
- `mcp-bearer` sends `Authorization` only when `COMMANDER_MCP_TOKEN` is set.

## How to get to it (user POV)

- Point an MCP client at `http://127.0.0.1:18791/mcp` (`.cursor/mcp.json`).
- POST JSON-RPC `initialize` then `tools/list` with `Mcp-Session-Id`.

## Driving it with drive-mcp

Preconditions:

- Doctor feature passed on the same URL.
- Shared instance: read-only is enough; do not call `machine.run` here.

- **Initialize.** Run
  `node .cursor/skills/verify-chefgroep-commander/helpers/drive-mcp.mjs --url http://127.0.0.1:18791/mcp --feature mcp-initialize --out artifacts/mcp-initialize.json`.
  `clientInfo.name` is `verify-chefgroep-commander`. `serverInfo.name` is
  `chefgroep-commander-gateway`. `sessionId` is non-empty.
- **List tools.** Run
  `node .cursor/skills/verify-chefgroep-commander/helpers/drive-mcp.mjs --url http://127.0.0.1:18791/mcp --feature tools-list --out artifacts/tools-list.json`.
  Names include `machine.run`, `machine.job`, `machine.task`,
  `machine.screenshot`.
- **Isolated same path.** Repeat with `--isolated` when the shared gateway
  requires a bearer you do not have.
- **Proof.** Artifact JSON includes `serverInfo` and the tool name list.

## Gotchas

- Cloud Agents do not auto-load `.cursor/mcp.json`. HTTP is the drive path.
- `content` text on tool results is display-only. Catalog identity is
  `structuredContent` on later calls.
- A missing `Mcp-Session-Id` after initialize is a failed session, not a
  successful empty list.
