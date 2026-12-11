# Commander ChatGPT Sites ingress

This is a thin, fail-closed ChatGPT Sites ingress for the existing Commander Streamable HTTP MCP gateway. It does not fork Commander semantics, device routing, leases, budgets, audit policy, or tool schemas.

## Why this exists

ChatGPT Sites can host an MCP server and create an associated ChatGPT plugin. This adapter lets a private Site terminate the ChatGPT-facing connection while the existing Commander gateway remains authoritative behind HTTPS. The Site stores the upstream bearer in hosted secrets; the credential is never committed or forwarded to the browser.

This is intentionally an **owner-only alpha** while it uses one shared upstream service identity. Do not share the Site or its plugin with a workspace or the public. Shared distribution requires per-user OAuth at Commander (or another identity-preserving design), not a shared bearer.

## Caller authentication and deployment gate

Every `GET`, `POST`, and `DELETE` request to `/mcp` must supply
`Authorization: Bearer <bridge-secret>`, matching the server-side
`COMMANDER_BRIDGE_AUTHORIZATION`. Use an independently generated secret of at
least 32 random URL-safe characters, never the upstream Commander bearer.
Missing, invalid, or reused configuration fails closed with 503; absent or
incorrect caller credentials return 401 before reading the body or contacting
Commander. Only authenticated calls receive the server's upstream identity.
`OPTIONS` returns transport metadata only and never contacts Commander.

**Sites owner-only ACLs are defense in depth, not MCP caller authentication.**
The calling plugin must demonstrably send the independent bridge bearer from a
secret configuration, not browser JavaScript, a URL, a cookie, or model-visible
instructions. This repository does not establish that Sites' generated plugin
supports that credential configuration. If it cannot send the bearer securely,
do not publish or enable this bridge; use the canonical Commander OAuth
connector instead. Do not weaken authentication to make a plugin connect.

Successful calls still share one upstream service principal; the bridge does not
preserve individual user identity. Restrict that principal's capabilities and
targets at Commander. Request bodies are streamed into a bounded buffer of at
most 1 MiB and cancelled on overflow, even without `Content-Length`. Responses
remain streamed. Egress is only to the configured HTTPS `/mcp` URL, with
redirects rejected and request/response headers allowlisted.

## Local preview of the Sites bridge

[See the locally rendered bridge landing page](docs/sites-bridge-landing-preview.png).
This is an informational page for the private integration, not the Commander product UI, a hosted deployment, or proof that ChatGPT can sign in or call Commander.

## Local verification

Requirements are the official Sites baseline: Node 22.13+ and Vite 8.

```bash
npm install
npm run build
```

For local runtime, copy `.env.example` to `.env.local` and set
`COMMANDER_UPSTREAM_AUTHORIZATION` and the independent
`COMMANDER_BRIDGE_AUTHORIZATION` to their respective `Bearer <token>` values
only on the local machine. Never commit either credential. Focused proxy tests
from the repository root require no Sites dependency installation or build:

```bash
node --test --test-reporter spec tests/gateway/chatgpt-sites-bridge.test.mjs
```

## Sites handoff

1. Open this directory as a local project in ChatGPT Work or Codex and ask `@Sites` to validate it as a Sites project.
2. Ask Sites to use the existing `/mcp` route as the Site MCP server and create the associated plugin without changing Commander tool semantics.
3. In Site settings, set `COMMANDER_UPSTREAM_MCP_URL` and the secrets `COMMANDER_UPSTREAM_AUTHORIZATION` and `COMMANDER_BRIDGE_AUTHORIZATION`. Configure the plugin's secret bearer separately and prove that missing and wrong credentials never reach Commander. If the plugin cannot supply it securely, stop here. Keep `.openai/hosting.json` secret-free.
4. Save a version first. Inspect the source/build and keep Site access **Only you**.
5. The Site owner publishes the private version, installs the generated plugin, and runs the acceptance flow in `docs/CHATGPT-APP.md`.

Publishing is deliberately not automated from this repository: Sites deployment is a production deployment and requires the authenticated Site owner plus an available Sites rollout.

Official references:

- https://help.openai.com/en/articles/20001547-hosting-a-plugin-with-chatgpt-sites
- https://learn.chatgpt.com/docs/sites
- https://github.com/openai/sites
