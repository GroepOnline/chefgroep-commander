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
