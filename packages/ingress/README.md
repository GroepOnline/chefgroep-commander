# packages/ingress

Generic optional ingress adapter registry. Commander stays healthy when this
package is absent.

```text
clients -> ingress adapters -> commander-gateway -> Tailscale -> commanderd
```

Adapters are declared in JSON (`COMMANDER_INGRESS_CONFIG` or
`~/.config/chefgroep-commander/ingress.json`). There is no global vendor switch.

Known types: `openai-secure-mcp-tunnel`, `streamable-http`, `stdio`, `cloudflare`.
Direct Streamable HTTP and local stdio already live in `packages/gateway` and
`packages/mcp-compat`; they do not need this registry to work.

Status fields are provider-neutral: `adapter_id`, `type`, `state`, `healthy`,
`ready`, `connections`, `reconnect_count`, `last_error_class`, `started_at`,
`version`.

`packages/mcp-cloudflare` is not this registry. It is a local Worker
that reports the loopback gateway contract. Its `local_action` compatibility
endpoint is disabled even after ChefGroep Auth (Authentik OIDC); it runs no programs. It does not register a `cloudflare`
ingress adapter and it does not accept device traffic.
