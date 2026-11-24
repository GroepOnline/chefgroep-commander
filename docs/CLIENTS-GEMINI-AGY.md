# Multi-Client MCP & MCP Apps Compatibility (Gemini WebApp, Antigravity / AGY, Claude, ChatGPT, Cursor, Codex)

ChefGroep Commander's central Streamable HTTP gateway (`/mcp`) and MCP Apps surface (`COMMANDER_APP_UI=1`) are designed to work consistently across modern MCP clients without moving policy, device routing, leases, or audit state out of the gateway.

## Supported Web & Desktop MCP Clients

| Client                          | Transport                                    | Allowed Browser Origin / Auth                                                      | MCP Apps (SEP-1865)                                                                              |
| ------------------------------- | -------------------------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| **Google Gemini WebApp**        | Streamable HTTP (`/mcp`)                     | `https://gemini.google.com` (+ OAuth 2.1 / trusted ingress bearer)                 | Inline & themed `ui://` resources (`text/html;profile=mcp-app`)                                  |
| **Google AI Studio**            | Streamable HTTP (`/mcp`)                     | `https://aistudio.google.com`                                                      | Inline & themed `ui://` resources                                                                |
| **Antigravity (AGY)**           | Streamable HTTP (`mcp_config.json`) or stdio | Native client (no browser Origin) + OAuth / loopback                               | Inline workspace card + `aux_pane` & `global` side-pane/sidebar entrypoints on `machine.devices` |
| **Gemini CLI**                  | Streamable HTTP (`~/.gemini/settings.json`)  | Native client + negotiated MCP protocol (`2025-11-25`, `2025-06-18`, `2025-03-26`) | Text + `structuredContent`                                                                       |
| **ChatGPT Web / Sites**         | Streamable HTTP (`/mcp`)                     | `https://chatgpt.com`, `https://chat.openai.com`                                   | Inline workspace & devices cards                                                                 |
| **Claude Web / Desktop / Code** | Streamable HTTP (`/mcp`)                     | `https://claude.ai` (Web) / native client                                          | Inline & themed `ui://` resources                                                                |
| **Cursor / Codex / Devin / Pi** | Streamable HTTP (`/mcp`) or stdio            | Native client (`.cursor/mcp.json`, `.codex-plugin/plugin.json`)                    | Text + `structuredContent`                                                                       |

Additional operator-approved HTTPS browser origins can be allowlisted via `COMMANDER_ALLOWED_ORIGINS` (comma-separated bare HTTPS origins without credentials, paths, queries, or wildcards). CORS responses reflect only an approved origin and set `Vary: Origin`.

## Antigravity (AGY) Plugin & MCP Apps

1. Generate a credential-free plugin bundle for an approved HTTPS MCP endpoint:

```bash
node scripts/package-chatgpt-plugin.mjs \
  --mcp-url https://YOUR_APPROVED_HOST/mcp \
  --out ~/.gemini/config/plugins/chefgroep-commander
```

The bundle includes:

- `plugin.json` — portable plugin manifest
- `mcp_config.json` — Antigravity / Gemini plugin MCP wiring (`serverUrl`)
- `mcp.json` — Streamable HTTP wiring for ChatGPT / Claude / Cursor / Codex
- `.codex-plugin/plugin.json` — Codex compatibility manifest
- `skills/` — 10 curated first-party Commander skills

2. With `COMMANDER_APP_UI=1` enabled on an authenticated gateway:

- `ui://commander/workspace-v1.html` (`machine.workspace.inspect`): inline read-only workspace snapshot with host theme adoption (`--color-*`, `--font-sans`, `host-context-changed`), `ping` handling, `tool-input` / `tool-cancelled` states, and `size-changed` auto-resize.
- `ui://commander/devices-v1.html` (`machine.devices`): read-only fleet inventory view with Antigravity `com.google.antigravity/ui` entrypoints (`aux_pane` and `global`) so it can be launched directly from the side pane "+" menu or sidebar with `{}`.

## Security Invariants Preserved

- Explicit `device_id` selection is always required for execution; `machine.devices` is strictly read-only inventory.
- Both MCP App views declare strict CSP (`connectDomains: []`, `resourceDomains: []`), render only via `textContent` (no `innerHTML`), and never receive gateway bearer tokens or cookies.
- Gateway sessions (`mcpSessions`) are bounded by TTL (default 12h) and max capacity (default 512) to prevent unbounded memory growth.
- Downstream remote device routing (`RemoteDeviceRouter`) enforces `redirect: 'error'` and a bounded response byte limit (default 12 MiB).
