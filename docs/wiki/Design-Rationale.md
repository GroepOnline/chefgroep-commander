# Design rationale and trade-offs

Consolidated from `wiki/Design-Rationale.md`, `droid-wiki/background/decisions.md`
and `droid-wiki/background/index.md`. Updated to `main@1f75f588` (v0.3.9).

Commander began as an evidence-backed rewrite of Desktop Commander workflows, not a
wholesale adoption of the donor runtime. This page records concise engineering
rationale, alternatives and consequences. It is not a transcript of private
reasoning; durable decisions belong in reviewable ADRs. The authoritative design
sources are [`docs/ARCHITECTURE.md`](../ARCHITECTURE.md),
[`docs/SECURITY.md`](../SECURITY.md) and [`docs/adr/`](../adr/).

## Decision record index

The ADRs define where execution semantics live and which dependencies remain
optional. Status matters: accepted architecture and proposed rollout work are not
interchangeable.

| Decision | Consequence | Source |
| --- | --- | --- |
| Protocol/daemon/gateway with MCP facade | Do not implement core semantics only in donor tool strings. | `docs/adr/ADR-0001-protocol-daemon-gateway-mcp-facade.md` |
| Device-local durable state | Sessions do not migrate by PID or implicit host selection. | `docs/adr/ADR-0002-stateless-gateway-device-local-state.md` |
| Capabilities, not regex security | Command blocklists remain UX guardrails. | `docs/adr/ADR-0003-capability-security-not-regex.md` |
| Embedded search | No required external ripgrep binary. | `docs/adr/ADR-0004-no-external-ripgrep.md` |
| Evidence versus semantic memory | Artifact bytes and compact event references are different planes. | `docs/adr/ADR-0005-chefshare-evidence-brain-semantic.md` |
| ChatGPT Streamable HTTP MCP | HTTP MCP is the canonical remote transport. | `docs/adr/ADR-0006-chatgpt-streamable-http-mcp.md` |
| Multiple ingress adapters | OpenAI is optional; all paths terminate on the same gateway. | `docs/adr/ADR-0007-multiple-ingress-adapters.md` |
| Screen capture via desktop authority | Portal consent is never downgraded to X11. | `docs/adr/ADR-0008-screen-capture-through-desktop-authority.md` |
| Standalone core | Organization integrations must be injected extensions. | `docs/adr/ADR-0010-standalone-core-extension-boundary.md` |
| Applied differs from verified | Speculation requires bounded dependencies and verified recovery. | `docs/adr/ADR-0011-async-verification-and-bounded-speculation.md` |
| Daytona browser desktop profile | Browser/computer-use targets stay provider-shaped and disposable. | `docs/adr/ADR-0012-daytona-browser-desktop-profile.md` |
| ChatGPT app surface | Optional read-only workspace app reuses inspection, never a second file backend. | `docs/adr/ADR-0013-chatgpt-app-surface.md` |
| Isolated CI artifact smoke | Artifact builds run on dedicated isolated capacity. | `docs/adr/ADR-0014-isolated-ci-artifact-smoke.md` |
| Optional OAuth | Introspection is a resource-server adapter, not a required identity provider. | `docs/adr/ADR-0015-optional-oauth-introspection.md` |
| Authenticated screenshot hops | Remote capture requires caller auth before forwarding. | `docs/adr/ADR-0016-authenticate-screenshot-hops-before-remote-forward.md` |
| Proposed device enrollment | Keypair pairing and signed action leases are future work, not current bearer routing. | `docs/adr/ADR-0017-device-enrollment-and-signed-execution-leases.md` |
| Opt-in bounded diagnostics | Fixed synthetic events are a narrow egress exception. | `docs/adr/ADR-0018-opt-in-gateway-observability.md` |
| Cross-built aarch64 releases | Both native targets publish together or not at all. | `docs/adr/ADR-0019-cross-built-aarch64-release.md` |
| Connect UI and operator dashboard | Read-only operator pages on the gateway; no second engine. | `docs/adr/ADR-0020-connect-ui-and-operator-dashboard.md` |
| Component operator surface | Operator web owns its own surface composition. | `docs/adr/ADR-0021-component-operator-surface.md` |
| Rootless BC-edge publisher | Release publishing runs on a trusted rootless publisher lane. | `docs/adr/ADR-0022-bc-edge-rootless-publisher.md` |
| SPACE CUA computer | Opt-in SPACE sandboxes plus an independent computer-use extension. | `docs/adr/ADR-0023-space-cua-computer.md` |
| Registered operator sessions | Browser identity uses registered, renewable operator sessions. | `docs/adr/ADR-0024-registered-operator-auth-sessions.md` |
| Serverless graph control spine | A request is a walk on the catalog graph; commanderd is the only resident leaf. | `docs/adr/ADR-0025-serverless-graph-control-plane.md` |
| Source-graph control allowlist | Only allowlisted source-graph module ids may be visited as control steps. | `docs/adr/ADR-0026-source-graph-control-allowlist.md` |
| Graph walk hash chain | Each walk step digests the previous digest; substitution is detectable. | `docs/adr/ADR-0027-graph-walk-hash-chain.md` |
| Native daemon, no bus/graph | commanderd stays a host-form runtime; the control graph is not embedded in it. | `docs/adr/ADR-0028-native-daemon-no-bus-graph.md` |

Two files still share ADR-0009:
`docs/adr/ADR-0009-control-contract-v2.md` (typed request identity/idempotency)
and `docs/adr/ADR-0009-sandbox-provider-target-fabric.md` (provider provisioning).
Use full titles/paths when citing them; renumbering is tracked in the
[improvement plan](Improvement-Plan.md).

The native runtime, Node workspace engine and retained compatibility server
represent staged ownership, not permission to create competing authorities.
Before replacing a boundary, update its ADR and prove compatibility/security
behavior.

## Distributed execution system, not “an MCP server with helpers”

**Decision.** Keep canonical semantics below MCP and expose MCP as one facade.

**Why.** Transport-specific APIs create duplicated security, lifecycle and result semantics. A versioned contract allows ChatGPT, local tools and future clients to share one execution model.

**Rejected alternative.** Add more MCP tools directly to the donor server. This is fast initially but cements donor strings and transport behavior as architecture.

**Cost.** More explicit protocol/versioning work and adapters.

## Stateless gateway, device-local runtime state

**Decision.** The gateway authenticates, authorizes and routes; `commanderd` owns sessions, jobs and host effects.

**Why.** Shell state is naturally machine-local. Centralizing it creates split-brain/reconnect complexity and turns the gateway into a fragile process host.

**Rejected alternative.** Run all jobs in the gateway. This weakens device affinity and horizontal scaling.

**Cost.** Device recovery and reconciliation semantics must be explicit. “Durable” cannot be claimed for live processes that disappear on daemon restart.

## Explicit addressing before generalized scheduling

**Decision.** Durable execution names `device_id`; only explicit placement-capable requests may choose a class/pool.

**Why.** Silent rerouting can mutate the wrong machine. Availability must not override intent.

**Rejected alternative.** Pick any healthy host when a route fails.

**Cost.** Callers must know when they want a specific device versus disposable capacity.

## Capabilities instead of command regexes

**Decision.** Authorize identity, paths, process class, network and secret use. Keep command deny lists only as UX guards.

**Why.** Equivalent shell effects can be encoded many ways. String matching cannot contain arbitrary code execution.

**Rejected alternative.** Expand `blockedCommands` indefinitely.

**Cost.** OS isolation and granular capability policy require more platform work.

## Structured bounded results

**Decision.** Return status, identifiers, cursors, digests, changed-file metadata and evidence references.

**Why.** Terminal text is ambiguous and unbounded output consumes model context. Stable identifiers support retries, reconciliation and audit joins.

**Rejected alternative.** Return one text blob and let each client parse it.

**Cost.** Protocol evolution and compatibility mapping.

## Transactional mutation with pre-images

**Decision.** Validate expected content, capture a pre-image, write atomically and produce evidence.

**Why.** Silent last-writer-wins and partial writes are unacceptable for autonomous editing.

**Rejected alternative.** Direct overwrite plus best-effort backup.

**Cost.** Storage, fsync and cleanup complexity.

## Applied and verified are separate

**Decision.** Reversible/compensatable work may proceed within a bounded speculative DAG; irreversible effects require stronger barriers.

**Why.** Fully serial verification is safe but slow. Unbounded speculation is fast but makes rollback unsafe.

**Rejected alternatives.** Treat process exit as proof; or allow unlimited optimistic descendants.

**Cost.** Taint propagation, compensation receipts and rollback verification become first-class state.

## Provider-neutral target fabric

**Decision.** Providers implement a normalized contract; Daytona and SPACE remain optional.

**Why.** Provider credentials, lifecycle and failure behavior must not leak into every caller. This preserves self-hosted and future hosted distributions.

**Rejected alternative.** Expose one provider directly as product semantics.

**Cost.** The abstraction must not collapse into a lowest-common-denominator API.

## Standalone core with extension seams

**Decision.** ChefFactory, Brain, ChefShare, Kater and Herdr may integrate but cannot become boot/runtime prerequisites.

**Why.** Dogfooding should use the same core as external/self-hosted deployments. Hidden internal coupling creates an unshippable fork.

**Rejected alternative.** Put organization policy and orchestration directly in core packages.

**Cost.** Explicit interfaces, injected policy and extension packaging.

## Evidence hierarchy

**Decision.** Bind claims to exact source SHA, workflow identity, immutable artifact digest, activated release and fresh runtime evidence.

**Why.** “Merged”, “green”, “released”, “deployed” and “healthy” answer different questions.

**Rejected alternative.** Use the latest successful run or prose status as proof.

**Cost.** More evidence collection and freshness handling, but far fewer false readiness claims.

## Read next

- [Migration](Migration.md) — donor boundary and installed-runtime cutover.
- [Lore](Lore.md) — dated changes from Git history.
- [Operations and evidence](Operations-and-Evidence.md) — the evidence ladder applied.
