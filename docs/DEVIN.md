# Devin Desktop MCP setup

Devin Desktop Next (the Windsurf-based editor) and Devin Local use different
configuration scopes. On Linux, Cascade MCP reads the shared user config at
`~/.config/devin/mcp_config.json` (or `$XDG_CONFIG_HOME/devin/mcp_config.json`).
The installed Next build checked for this setup was `1.126.0-next`, Codeium
`1.48.2`, commit `dfa4a2d639b8a05ab72387c12f1aafca1b4c3cb9`. Devin Local CLI
also reads this user scope, and additionally supports project scope at
`.devin/mcp_config.json` and private local scope at
`.devin/mcp_config.local.json`. The shared project file is for Devin Local;
Cascade's documented configuration is the user file.

The `.devin/mcp_config.example.json` file is a secret-free, opt-in project
template. Copy it to `.devin/mcp_config.json` only when you have an approved
Commander gateway URL reachable from this laptop. Set `COMMANDER_MCP_URL` and
`COMMANDER_MCP_TOKEN` in Devin's process environment using your approved local
secret mechanism. Devin documents `${env:NAME}` interpolation for HTTP URLs and
headers. An unset variable becomes an empty string, which causes connection or
authentication failures. Never paste credentials into the shared project
config. The ignored `.devin/mcp_config.local.json` is available for private
overrides.

The laptop is an editor client. Commander gateway and native execution remain
on an approved remote host. The gateway binds to loopback, so a remote gateway
needs an approved private forwarding or ingress path before this client can
reach it. Do not use `127.0.0.1` as the remote host address or expose the device
daemon publicly. The repository's Cursor Cloud bootstrap is for Cursor Cloud;
do not run it on the laptop.

For a gateway reachable through an approved loopback forward, health and the
MCP initialize/tools-list checks can be run from this repository:

```sh
curl -fsS "${COMMANDER_MCP_URL%/mcp}/healthz"
node .cursor/skills/verify-chefgroep-commander/helpers/drive-mcp.mjs \
  --url "$COMMANDER_MCP_URL" --feature mcp-initialize
node .cursor/skills/verify-chefgroep-commander/helpers/drive-mcp.mjs \
  --url "$COMMANDER_MCP_URL" --feature tools-list
```

The helper accepts loopback URLs and reads an optional bearer token from
`COMMANDER_MCP_TOKEN`. For a non-loopback approved ingress, use Devin's MCP
connection status and tool listing; the helper deliberately does not probe
remote hosts. A config entry only declares a client connection; it does not
prove that the gateway is reachable, authenticated, deployed, or healthy.

References: [Cascade MCP configuration](https://docs.devin.ai/desktop/cascade/mcp)
and [Devin CLI MCP configuration](https://docs.devin.ai/cli/extensibility/mcp/configuration).
