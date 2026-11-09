# OpenAI tunnel

## Purpose

This optional adapter supervises a pinned OpenAI tunnel client that forwards outbound tunnel traffic to the loopback gateway. It is not part of commanderd.

## Lifecycle

`OpenAiTunnelRuntime` in `packages/ingress-openai-tunnel/src/runtime.mjs` wraps the client process and adapter health. `packages/ingress-openai-tunnel/src/process-plan.mjs` constructs the launch plan and bounded restart backoff. Secrets come through private adapter files rather than inherited service environments.

`packages/ingress-openai-tunnel/src/lock.mjs` pins tunnel-client-runtime **v0.0.14**, source commit `0f870e50a973fa820d4c409000059e181e8d242b`. `third_party/openai-tunnel-client.lock.json` carries artifact pins; binary checks validate version and digest. The installer supports planning before apply.

## Security boundary

Enabling this adapter explicitly permits the configured OpenAI tunnel egress, and MCP payloads traverse that service. It does not expose a public daemon listener or transfer OpenAI credentials into execution jobs. Adapter readiness, poll success and Commander health are different observations.

## Modification

Update the lock validator, pinned artifacts and tests together. Do not replace an exact pin with latest. Use `deploy/linux/install-openai-ingress.sh` for the documented optional install lifecycle, not a hand-built service overwrite.

See [ingress](Packages-ingress.md), [transport](Feature-Transport.md) and [security](Security-and-Policy.md).

## Key source files

| File | Purpose |
| --- | --- |
| `packages/ingress-openai-tunnel/src/runtime.mjs` | Client supervision |
| `packages/ingress-openai-tunnel/src/config.mjs` | Loopback configuration checks |
| `packages/ingress-openai-tunnel/src/secrets.mjs` | Adapter-only secret loading |
| `packages/ingress-openai-tunnel/src/lock.mjs` | Pinned release contract |
| `deploy/linux/install-openai-ingress.sh` | Optional install and activation procedure |

## Scope and history

11 source files; shared ingress tests cover configuration, security, supervision and isolation. See [measurement limits](By-the-Numbers.md).
