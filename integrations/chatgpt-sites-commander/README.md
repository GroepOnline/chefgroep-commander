# Commander ChatGPT Sites ingress

This is a thin, fail-closed ChatGPT Sites ingress for the existing Commander Streamable HTTP MCP gateway. It does not fork Commander semantics, device routing, leases, budgets, audit policy, or tool schemas.

## Why this exists

ChatGPT Sites can host an MCP server and create an associated ChatGPT plugin. This adapter lets a private Site terminate the ChatGPT-facing connection while the existing Commander gateway remains authoritative behind HTTPS. The Site stores the upstream bearer in hosted secrets; the credential is never committed or forwarded to the browser.

This is intentionally an **owner-only alpha** while it uses one shared upstream service identity. Do not share the Site or its plugin with a workspace or the public. Shared distribution requires per-user OAuth at Commander (or another identity-preserving design), not a shared bearer.

## Local verification

Requirements are the official Sites baseline: Node 22.13+ and Vite 8.

```bash
npm install
npm run build
```

For local runtime, copy `.env.example` to `.env.local` and set `COMMANDER_UPSTREAM_AUTHORIZATION` to `Bearer <token>` only on the local machine. Never commit it.

## Sites handoff

1. Open this directory as a local project in ChatGPT Work or Codex and ask `@Sites` to validate it as a Sites project.
2. Ask Sites to use the existing `/mcp` route as the Site MCP server and create the associated plugin without changing Commander tool semantics.
3. In Site settings, set `COMMANDER_UPSTREAM_MCP_URL` and the secret `COMMANDER_UPSTREAM_AUTHORIZATION`. Keep `.openai/hosting.json` secret-free.
4. Save a version first. Inspect the source/build and keep Site access **Only you**.
5. The Site owner publishes the private version, installs the generated plugin, and runs the acceptance flow in `docs/CHATGPT-APP.md`.

Publishing is deliberately not automated from this repository: Sites deployment is a production deployment and requires the authenticated Site owner plus an available Sites rollout.

Official references:

- https://help.openai.com/en/articles/20001547-hosting-a-plugin-with-chatgpt-sites
- https://learn.chatgpt.com/docs/sites
- https://github.com/openai/sites
