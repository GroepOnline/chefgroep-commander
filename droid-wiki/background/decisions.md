# Decisions

The ADRs define where execution semantics live and which dependencies remain optional. Their status matters: accepted architecture and proposed rollout work are not interchangeable.

| Decision | Consequence | Source |
| --- | --- | --- |
| Protocol/daemon/gateway with MCP facade | Do not implement core semantics only in donor tool strings. | `docs/adr/ADR-0001-protocol-daemon-gateway-mcp-facade.md` |
| Device-local durable state | Sessions do not migrate by PID or implicit host selection. | `docs/adr/ADR-0002-stateless-gateway-device-local-state.md` |
| Capabilities, not regex security | Command blocklists remain UX guardrails. | `docs/adr/ADR-0003-capability-security-not-regex.md` |
| Embedded search | No required external ripgrep binary. | `docs/adr/ADR-0004-no-external-ripgrep.md` |
| Evidence versus semantic memory | Artifact bytes and compact event references are different planes. | `docs/adr/ADR-0005-chefshare-evidence-brain-semantic.md` |
| Multiple ingress adapters | OpenAI is optional; all paths terminate on the same gateway. | `docs/adr/ADR-0007-multiple-ingress-adapters.md` |
| Standalone core | Organization integrations must be injected extensions. | `docs/adr/ADR-0010-standalone-core-extension-boundary.md` |
| Applied differs from verified | Speculation requires bounded dependencies and verified recovery. | `docs/adr/ADR-0011-async-verification-and-bounded-speculation.md` |
| Optional OAuth | Introspection is a resource-server adapter, not a required identity provider. | `docs/adr/ADR-0015-optional-oauth-introspection.md` |
| Proposed device enrollment | Keypair pairing and signed action leases are future work, not current bearer routing. | `docs/adr/ADR-0017-device-enrollment-and-signed-execution-leases.md` |
| Opt-in bounded diagnostics | Fixed synthetic events are a narrow egress exception. | `docs/adr/ADR-0018-opt-in-gateway-observability.md` |

Two files use ADR-0009: `docs/adr/ADR-0009-control-contract-v2.md` and `docs/adr/ADR-0009-sandbox-provider-target-fabric.md`. Use full titles/paths when citing them to avoid confusing typed execution/leases with provider provisioning.

The native runtime, Node workspace engine and retained compatibility server represent staged ownership, not permission to create competing authorities. Before replacing a boundary, update its ADR and prove compatibility/security behavior.

See [architecture](../overview/architecture.md), [security](../security.md) and [migration](migration.md).
