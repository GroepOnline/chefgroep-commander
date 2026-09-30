# Execution, security and failure-state anatomy

**Audited source:** `main@221e360ae77a62e6a8cb512041564a171dea8745`, 19 September 2026. This describes code entry points, source invariants and the separate evidence required for runtime guarantees. It is not an assertion that every configured fleet member enforces every option.

## Trust boundaries, in request order

1. **Caller identity and ingress.** `packages/gateway/src/cli.mjs` loads gateway bearer/OAuth configuration and a device identifier. `packages/gateway/src/server.mjs:createGateway` rejects non-loopback binds. Optional ingress, including `packages/ingress-openai-tunnel`, routes to the gateway, not to a public daemon. Ingress TLS and gateway identity are separate trust decisions. Validate actual proxy/edge authorization with negative tests before advertising internet reachability.
2. **MCP parsing and authorization.** `server.mjs:handleRpc` resolves identity, checks tool-specific authorization and validates request shapes. `packages/gateway/src/auth.mjs` provides bearer normalization, and `oauth.mjs` optional OAuth validation. The policy layer is not a global authorization grant from an agent's prompt. `packages/policy/src/policy.js` owns capability checks and shared limits; `ux-blocked.js` command regex is a UX warning rather than OS isolation.
3. **Explicit target and second hop.** `remote-router.mjs` maps a requested device to an approved endpoint, checks eligibility, and forwards with a separate gateway-to-device authentication mechanism where configured. `device_id` must not silently become 'whichever host answered'. A healthy Tailscale node is not proof that its Commander adapter is healthy. `packages/policy/src/device-registry.js` models device/adapter eligibility.
4. **Screenshot authorization.** `server.mjs` authenticates the caller before a remote screenshot forward (`screenRequireAuth`, per-identity routing in `handleRpc`, source around lines 617, 752 and 903). `packages/screen` distinguishes XDG Portal/Wayland from explicit X11; portal denial must not grant fallback. Screenshot responses cap image payload and use bounded managed-file retention. This is privileged desktop access, not a harmless status tool.
5. **On-device command authority.** `packages/jobs`, `packages/tasks` and optionally Rust `crates/commanderd` own actual process selection and execution. The gateway does not turn remote device execution into a universal host shell. Actual OS isolation guarantees require a configured profile and platform-specific negative tests; `blockedCommands` cannot replace them.
6. **Durable evidence boundary.** `packages/audit/src/store.js` hash-chains redacted audit metadata over SQLite and verifies chains; SQLite alone is not immutable. `packages/evidence` creates external evidence references, distinct from raw secret-bearing output. `packages/gateway/src/observability.mjs` contains opt-in Sentry/PostHog instrumentation with sanitization; `zero unexpected telemetry` must be verified at effective environment configuration and egress, not inferred from the old donor-stripping report.

## Execution lifecycle: what states actually mean

- `machine.run` is a bounded single execution with wait/timeout/result modes governed by gateway policy; it is not a model-thinking loop. Native `crates/commanderd/src/main.rs:run_json` explicitly supports `wait=exit` only. Gateway and supervisor layers may implement other waits; do not say `run-json` itself provides them.
- `machine.task` is a bounded multi-step agent process through `packages/tasks`. It requires an installed agent executable and approved policy. The underlying LLM is an external caller/child, not a model included in Commander.
- Session/job identity is device-bound (`device_id/session_id/job_id`), not a PID usable across hosts. `packages/jobs/src/session.js`, `supervisor.js`, `runtime-ledger.js`, `commanderd-client.js` and `crates/commanderd/src/{runtime,supervise,process}.rs` define the real lifecycle.
- A restart may preserve session identifiers, cwd/config metadata and audit, but **live in-memory jobs do not automatically survive daemon death**. The alpha contract explicitly classifies native-owned process groups as terminated/lost after owner restart. Never advertise seamless reattachment without dedicated proof.
- `packages/execution` distinguishes `applied` from `verified`, failed verification from compensation, and compensation from independently verified rollback. A successful shell exit does not prove a filesystem or infrastructure effect was independently verified.
- `packages/files` provides expected-hash validation, atomic writes, snapshot/revert and workspace transaction guards. The native snapshot store in Rust is a separate implementation seam; a snapshot is not equivalent to rolling back arbitrary external side effects.
- `packages/protocol/src` provides typed request/execution identity and envelopes, `crates/protocol/src/lib.rs` the Rust counterpart. Equality of naming is not proof of parity; cross-language conformance vectors and tests are necessary.

## Threat model and fail-closed cases

| Situation | Correct boundary | Evidence to demand |
|---|---|---|
| Anonymous request to an authenticated gateway | reject before protected remote forwarding, including screenshot | `tests/gateway/screenshot.test.mjs`, auth negative tests on the exact SHA, actual ingress probe |
| Missing/empty allowed directories | deny rather than default to full filesystem | `packages/mcp-compat/README.md`, `packages/policy` tests and gateway config readback |
| Unknown, offline, revoked or capability-ineligible device | reject explicit target, never silently substitute | `remote-router.mjs`, device-registry tests, fresh fleet inventory |
| Path traversal, symlink escape, executable Git filters, concurrent file edits | deny or conflict before mutation | `packages/files/src/workspace-guard.js`, workspace/rollback tests; PR #109 fix not on this main |
| Revoked/mismatched bearer or audience | fail before effect | gateway auth and OAuth tests plus actual production edge negative test |
| Wayland portal denies capture | deny capture; no X11 downgrade | `packages/screen/src/xdg-portal.mjs`, screenshot negative tests |
| Malformed provider credentials, non-allowlisted SDK host | reject before sandbox creation | `packages/targets/src/{daytona,runtime,provider}.js`, target tests |
| Native child or service dies during a job | mark lost/unknown, preserve ledger and diagnostic evidence | runtime ledger restart tests and actual canary |
| Vendor is still running alongside Commander | do not claim vendor-independent replacement | fresh process inventory, CHE-199 acceptance and egress capture |
| Telemetry opt-in or secret-bearing workload identifier | redacted, consented export only; otherwise fail closed | `observability.mjs` tests; open PR #110 addresses unmerged workload-ID redaction |

## Identity/control-plane work not to overclaim

`docs/adr/ADR-0017-device-enrollment-and-signed-execution-leases.md` is a proposed device-keypair enrollment direction, not proof of fleet-wide deployed mTLS. `docs/FLEET-VISIBILITY.md` is a product/view contract, and explicitly says not all columns are implemented. Keep enrollment, authentication, connectivity, running binary digest, installed artifact digest and health as independent columns. The gateway's read-only `/healthz.release` is startup-bound; a manifest, symlink or successful HTTP 200 alone is insufficient proof of activated matching native bytes. CI, deploy manifests and evidence receipts belong to different trust domains.

## Evidence not gathered in this research

No penetration test, end-to-end internet ingress probing, production negative OAuth test, exhaustive dependency CVE scan, live load/latency measurement, multi-tenant isolation test or executed vendor-off canary was performed. Read-only host inspection demonstrated that first-party and vendor processes co-exist on Jan and AWS, not that every advertised behavior is safely reachable from this chat. Open operational issues are recorded in the [current state](2026-09-19-Current-State) and [roadmap](2026-09-19-Operations-and-Roadmap).

**Primary internal sources:** [`docs/SECURITY.md`](../docs/SECURITY.md), [`docs/ARCHITECTURE.md`](../docs/ARCHITECTURE.md), [`docs/protocol/v1.md`](../docs/protocol/v1.md), [ADR-0016](../docs/adr/ADR-0016-authenticate-screenshot-hops-before-remote-forward.md), [ADR-0017](../docs/adr/ADR-0017-device-enrollment-and-signed-execution-leases.md), [ADR-0018](../docs/adr/ADR-0018-opt-in-gateway-observability.md), [`docs/ALPHA-DELIVERY.md`](../docs/ALPHA-DELIVERY.md).
