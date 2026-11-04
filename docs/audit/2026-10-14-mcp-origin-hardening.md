# MCP browser Origin / DNS-rebinding guard (2026-10-14)

Scope: `packages/gateway/src/server.mjs` and `tests/gateway/streamable-http.test.mjs`.
The existing loopback-only anonymous MCP path previously processed arbitrary browser `Origin` and `Host` values; CORS response headers do not stop a state-changing request. This guard rejects untrusted Origin values and non-loopback Host authorities **before** transport preflight, authentication/session allocation, or tool handling.

- Non-browser clients may omit `Origin`, but anonymous loopback requests must use a loopback Host.
- Browser callers may use exact `https://chatgpt.com` or `https://chat.openai.com`, or an exact same-origin loopback HTTP origin. Authenticated gateway deployments may also use exact same-origin HTTPS; bearer/OAuth checks remain mandatory.
- Reject `null`, suffix spoofing, public HTTP same-host, and DNS-rebound Host values on anonymous loopback. No new public bind, credential, provider, or external egress is introduced.

Regression: `node --test tests/gateway/streamable-http.test.mjs`. Required gates: lint, repository Node tests, exact-head CI and security review. A passing source test is **not** proof of a deployed authenticated ChatGPT MCP canary.
