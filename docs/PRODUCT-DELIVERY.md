# ChefGroep Commander — execution roadmap and proof gates

> **Status:** executable productization plan, not a deployment receipt. Prepared 2026-10-18 against repository `main` and active issues/PRs. Supersedes **no** release/ADR/merge policy. The core engineering [roadmap](ROADMAP.md), [security](SECURITY.md), [migration](MIGRATION.md), [canary](CANARY.md) and [release](RELEASE.md) remain authoritative.
>
> **Product intent:** [PRODUCT-VISION.md](PRODUCT-VISION.md). **UX acceptance:** [PRODUCT-EXPERIENCE.md](PRODUCT-EXPERIENCE.md). **Separate public demo:** [PUBLIC-PRODUCT-DEMO-GRANT.md](PUBLIC-PRODUCT-DEMO-GRANT.md).

## 1. Reality baseline and evidence rules

| Layer | Observed 2026-10-18 | What it proves / does not |
| --- | --- | --- |
| Source | `main` `package.json` version `0.3.4` | Version in repository, not what a server executes |
| Published release | [v0.3.3](https://github.com/GroepOnline/chefgroep-commander/releases/tag/v0.3.3) published 2026-10-15 | Artifact publication, not installed identity or live parity |
| Remote first-party ChatGPT | [#55](https://github.com/GroepOnline/chefgroep-commander/issues/55), [#191](https://github.com/GroepOnline/chefgroep-commander/issues/191) open | Code/tests or OAuth metadata alone do not prove ordinary ChatGPT web E2E |
| Vendor retirement | [CHE-199 / #188](https://github.com/GroepOnline/chefgroep-commander/issues/188) open | M4 remains an acceptance dependency |
| ChatGPT registered App IDs | [#223](https://github.com/GroepOnline/chefgroep-commander/pull/223) open (consolidates superseded #211/#221) | Packaging/ID normalization is not integrated until merged and verified on the live App |
| SPACE command route | [#214](https://github.com/GroepOnline/chefgroep-commander/pull/214) draft | Mock SSE/permission tests, not live KVM admission |
| CUA Spaces transport | [#215](https://github.com/GroepOnline/chefgroep-commander/pull/215) draft | Mock transport, not approved desktop GUI session |
| Public demo contract | [#216](https://github.com/GroepOnline/chefgroep-commander/pull/216) | Documentation/plan; no sandbox/frontend/deploy proof |
| Current connected fleet / installed versions | **Unknown without live target readback** | Do not claim runtime parity from GitHub alone |

A CI-green head, GitHub release, live `/healthz`, OAuth metadata probe, authenticated MCP smoke and actual user interaction from normal ChatGPT are *different* evidence milestones. Preserve the SHA/digest plus log/run IDs.

## 2. Critical path and parallelism

```mermaid
flowchart LR
  A["P0: exact release + identity +\nM4 vendor-off canary/rollback"] --> B["P1: ChatGPT/remote\nfirst-party acceptance"]
  B --> C["P2: unified operator\nControl Center"]
  A --> D["P3: external/self-hosted\npackaging and auth portability"]
  A --> E["P4: provider fabric\nand isolated sandbox admission"]
  C --> F["P5: grant-ready real\npublic demo"]
  E --> F
  F --> G["Domain / real product\non .tech / one submission"]
  D --> H["P6: team/hosted\nproduct discovery"]
  C --> H
```

Parallel work **allowed:** UX prototyping, security tests, provider adapter R&D, documentation, branding, comparison studies and offline E2E harnesses. These do **not** authorize broad production M5 provisioning ahead of M4. The grant demo may be built in an isolated non-production environment, but must not be represented as fleet or tenant readiness.

### P0 — Release and real fleet replacement (highest priority)

**Outcome:** at least one enrolled canary device executes the first-party exact release with vendor Desktop Commander stopped, preserves required parity, then performs a successful rollback and post-rollback smoke.

- Reconcile live desired, published, installed and running SHAs/digests, not version labels alone.
- Repair the actual release/publisher bottleneck without weakening provenance, CI or checks. Read [RELEASE.md](RELEASE.md).
- Confirm exact-head merge gate and adversarial review, immutable release attestations, genuine native AMD64/ARM64 coverage.
- Canary: first-party HTTPS/OAuth MCP, one actual local/remote command, file inspection, bounded task, session and audit.
- Prove vendor-off including rollback against exact artifact; preserve original vendor install until proof is accepted.
- Ring out via [MIGRATION.md](MIGRATION.md); untrusted/offline devices remain exceptions, never counted healthy.

**Exit:** release SHA + digest receipt, installed/running readbacks, CHE-199 canary traces and executed rollback receipt. No automatic full-fleet retirement before this.

### P1 — First-party ChatGPT and client parity

**Outcome:** an ordinary ChatGPT web conversation (not only developer harness tests) attaches Commander as a registered app and successfully performs OAuth → discover → inspect → bounded execution → receipt → revoke.

- Normalize canonical App IDs via [#223](https://github.com/GroepOnline/chefgroep-commander/pull/223), which consolidates the former #211/#221 app-ID and CIMD work.
- One first-party gateway OAuth resource; verify metadata, JWKS, audience/scope, token refresh/revocation, `WWW-Authenticate` denial and cookie/bearer separation.
- Use existing [CHATGPT-APP.md](CHATGPT-APP.md) workspace MCP UI, not a duplicate execution engine.
- Test ChatGPT, CLI and stdio against same source SHA, target and authorization result.
- Keep optional CF/OpenAI/direct ingress interchangeable, with private device route.

**Exit:** normal ChatGPT App human test transcript/screenshots + exact app ID, resource and one correlated on-device receipt, negative scope/revoke tests. Issues [#55](https://github.com/GroepOnline/chefgroep-commander/issues/55) and [#191](https://github.com/GroepOnline/chefgroep-commander/issues/191) advance based on this proof only.

### P2 — One trustworthy Control Center

**Outcome:** a mobile-capable operator UI that actually uses the same gateway and shows fleet, sessions, jobs, files and audit with correct identity and failure states.

- Incrementally extend `packages/operator-web` and existing same-origin gateway UI.
- Implement Overview/Machines, Workspaces, Sessions/Jobs, Audit/Release identity **before** high-risk Computer or public sandbox controls.
- Query redacted source-backed data; never infer active release from installed symlink.
- Add granular identity, grant, approval and revocation details; deny unsupported mutations.
- Start with read-only operator golden journeys, then scoped execute/cancel, guarded file writes and rollback.
- Implement clear mobile/tablet layouts and accessibility checks.

**Exit:** UX-01 through UX-06 and UX-10 from [PRODUCT-EXPERIENCE.md](PRODUCT-EXPERIENCE.md) pass against a real isolated canary; offline/unreachable/unknown cannot show as healthy.

### P3 — Computer control with consent (optional extension)

**Outcome:** authentic observe → authorize → action → observe on a *named* approved desktop, without broad persistent permission.

- Retain existing `CuaComputerExtension` policy and screenshot/window/snapshot verification.
- Integrate [#215 Cua Spaces transport](https://github.com/GroepOnline/chefgroep-commander/pull/215) only after independent review, exact-head CI, driver ID/tool attestation and operator-owned callbacks.
- Do not distribute FSL-licensed `cua-spacesd` or AGPL perception code by accident; transport source stays separate.
- Respect Wayland portal consent (no fallback after refusal) and GUI session ownership.
- Device input rights never follow from having permission to execute shell commands.

**Exit:** real pre/post screenshot/input receipt on an explicitly approved test desktop; denial/revocation tests; no production computer takeover.

### P4 — Provider-neutral sandboxes and CUA/SPACE research

**Outcome:** create, inspect, execute and destroy an actual ephemeral target under exact owner, TTL, spend and capabilities; no real-host fallback.

- First establish target fabric provider-neutral contracts and test external org portability (CHE-243 injection of repo allowlists/grant brokers).
- Daytona remains an optional adapter. [#214 SPACE](https://github.com/GroepOnline/chefgroep-commander/pull/214) is opt-in, requires service-owned hosts/tokens and independent owner/expiry checks. Keep its `execution_ready:false` and `ttl_enforced:false` honest until live admission.
- Provisioning requires finite TTL, idempotent create/cancel, independent cleanup reconciliation, output bounds, outbound egress policy, quota and provider spend receipts.
- No reusable visitor credential and no public connection to private fleet. A provider error is a surfaced error, not a silent device swap.
- Validate real KVM/Firecracker behavior if using SPACE, including attach, SSE terminal state, cleanup and a restart interruption.

**Exit:** targeted provider E2E on an isolated host; no leaked resources/cross-principal access; clean denial on malformed/expired/unauthorized; verified provider cleanup and cost.

### P5 — Public product demo and optional .tech grant

**Outcome:** a genuine public Commander application, not a static microsite or mock output. Domain registration **deferred** until technical readiness.

- Build `/`, `/demo`, `/how-it-works`, `/security`, `/docs` on existing operator-web design/API, or a thin same-origin public shell.
- Visitor is bound to separately provisioned disposable sandbox only; use a tiny command allowlist, rate limiting, session quotas and abuse budget.
- Show actual filesystem, one real permitted command, typed output, audit/correlation ID and target lifecycle.
- Full mobile/browser + external-network smoke on an existing approved staging hostname. Record immutable image/source SHA, end-to-end run, destroy receipt and rollback.
- Only then reassess `chefcommander.tech` or another suitable .tech registrar price/renewals, approve payment, bind it as the **real primary working app** origin and verify HTTPS/canonical routes.
- For the [.tech No Excuses Fund](https://noexcuses.get.tech/) verify terms and eligibility on submission day, 24-month hosting constraint, project ownership and one submitted application by **2026-12-15**. Capture provider receipt in the existing Neon CRM; do not call an unsubmitted research record approved.

**Exit:** external browser completes end-to-end live workflow on the future .tech origin. Grant receipt is separate from product acceptance.

### P6 — Independent external product offering

**Outcome:** an external deployment that does not require ChefGroep-owned keys, repos, infrastructure or data.

- Remove organization-specific assumptions via injected policy/provider/identity adapters.
- Installer + upgrade/rollback guide, supported OS matrix, compatibility contract, licensing inventory, docs and local first-run wizard.
- Prove team/resource isolation, revocation, data export, backup/restore and operator limits. No shared tenant gateway before this proof.
- Only then evaluate hosted infrastructure, billing, SLAs, open-source/commercial license split and support promises.

**Exit:** fresh unrelated organization can install, enroll, connect, authorize, execute and inspect while another organization provably cannot read or affect its resources.

## 3. What ships in each user-visible product milestone

| Milestone | Operational UI | ChatGPT/API | Core/backing proof | Release status |
| --- | --- | --- | --- | --- |
| **Internal trusted alpha** | Device/workspace inspection and basic run | Authenticated direct MCP | Verified installed canary, capability denial and audit | No broad fleet claims |
| **Operator beta** | Fleet/run/audit/release panels with error semantics | Real ChatGPT web action | Source/digest readback, bounded jobs and M4 rollback | Internal controlled ring |
| **Computer pilot** | Screenshot + input with consent | Narrow GUI tools | Window attest, portal consent, driver-session binding | Separate explicitly admitted devices |
| **Sandbox developer preview** | Sandbox lifecycle, terminal/files, usage | Provider-neutral prepare/run/dispose | Real isolated target, owner/TTL/quota/cleanup | Isolated non-prod preview |
| **Public demo** | Self-contained interactive site/demo | Same gateway contracts, restricted visitor | Real bounded command and destroy receipt | Separate hardened public deployment |
| **Self-hosted team release** | Multi-user access, audit and upgrades | Stable documented SDK/App | Independent organization install and access isolation | Externally supported release |
| **Managed offering** | Organization admin, usage/billing/support | Tenant-scoped API/apps | Independent tenant tests, service operations and pricing | Future decision |

## 4. Concrete engineering work packages

| Work package | Primary repo/module | Dependencies | Tests/receipt |
| --- | --- | --- | --- |
| Source/artifact/runtime reconciliation | `chefgroep-commander` deploy, release; fleet owners | Release publish health, installed access | Exact active digest, rollback |
| App ID + human ChatGPT acceptance | Plugin, gateway, Auth integration | Accepted remote OAuth | Human web attach/read/execute/revoke |
| Operator fleet and runs | `packages/operator-web`, gateway | Typed query/audit fields | Honest stale/offline/unknown states |
| Workspace change/recovery UX | Operator-web + files/execution | Pre-image/revision contracts | Competing edit/revert tests |
| GUI controller | `packages/computer`, `packages/screen`, target transport | GUI grant and native active window | Consent/denial/real desktop screenshot |
| Disposable sandbox worker | `packages/targets` + approved provider | M4 and separate provider admission | Create/run/expiry/cleanup/cost |
| Public demo service | Operator-web + isolated demo API deployment | Safe sandbox lifecycle | Anonymous boundary, abuse quota, E2E |
| Independent packaging | CLI/plugin/release, auth provider injection | Stable core + licensing | Fresh-org install without internal secrets |

**Cross-repository separation:** ChefFactory is orchestration/CI intent, `chefgroep-auth` supplies optional internal identity, `chefgroep-status` observes cross-product health, `chefgroep-skills` captures operating procedures, `chefgroep-marketplace` distributes approved components. Commander executes only its own admitted requests. Never introduce shadow databases/schedulers/merge authorities into Commander.

## 5. Security and regression acceptance matrix

| Test | Expected observation |
| --- | --- |
| Unknown/unauthenticated external caller invokes `/mcp` | 401 with correct metadata; zero session and zero execution |
| Caller supplies another `device_id` or sandbox owner | Denied before dispatch; no fallback host |
| Missing execute grant after read-only auth | Read okay where allowed, execute denied |
| Expired/revoked OAuth or GUI permission | Next effect denied; existing effects not replayed |
| Non-allowlisted file/root, command, provider origin or egress | Rejected before side effect |
| Two concurrent users with separate sandboxes | Cannot read, mutate or cancel each other's work |
| Ambiguous network timeout after mutation | `unknown` until verified readback; no automatic retry |
| Gateway/daemon restart | Correct lifecycle and lost/terminal semantics, no invented PTY recovery |
| Concurrent file edits | Expected revision conflict and safe non-overwrite |
| Cancel/TTL/provider error | Provider cleanup readback + cost receipt, no zombie resource |
| Live GUI input | Attested active window/snapshot and explicit consent |
| Release promotion | Exact SHA/digest, independent CI, canary and rollback |
| First-party ChatGPT connection | Actual human web journey, not just a local simulation |
| Public demo | No private fleet/secret access; real command output and audit |

## 6. Quality gates, SLO candidates and dashboards

No success claim without a named **artifact + SHA** and direct test or runtime output.

- **Correctness/security gates:** zero unauthorized effects, zero silent fallback, zero leaking private credentials in audit.
- **Release readiness:** exact-head named CI check and independent review; artifact digest and source provenance; live readback and rollback.
- **Operational health:** distinct enrolled, connected, healthy, admitted and converged counts, with unknown/offline included in denominator.
- **Latency/availability:** measure real p50/p95 command start, streaming lag, reconnect, completed vs unknown tasks; set contractual SLA only after measuring.
- **Demo cost:** provider TTL cleanup and spend per real session, fixed global budget; stop providing new sessions on threshold.
- **Product activation:** first successful bounded action and first successful ChatGPT web action, with consented and redacted measurement only.

Published release and installed runtime remain distinct cards. Use existing Status/observability surfaces only where authorized; do not add unexpected external telemetry.

## 7. Risks and explicit stop/kill criteria

| Risk | Kill / correction |
| --- | --- |
| Grant deadline pushes premature public remote execution | Do not expose; present a safe limited demo only after actual isolation tests |
| Developer demo becomes backdoor into ChefGroep fleet | Separate identity/resources with no route; security negative tests must prove denial |
| Provider adapter claims too much on mocked tests | Keep disabled and label as experimental until real provider end-to-end |
| GUI transport bypasses human consent | Stop capability; never infer approval from successful connection |
| Runner/CI claims release is safe | Require exact-head CI plus canary/runtime source/digest/rollback evidence |
| External customer requires company-owned resources to operate | Not a standalone product; fix configurable policy/provider seams |
| Public pricing or licenses are guessed | Stop launch copy until legal/license and pricing verification |
| Browser mock is presented as a working product | No grant submission; replace with true command and receipt |

## 8. Decisions and outstanding gates

**Already architectural commitments:** first-party model-neutral core; private enrolled machines; explicit devices; capability+budget policy; bounded tasks; distinct CI/Factory ownership; release proof before fleet cutover.

**Now to implement and prove:** M4 canary, ordinary ChatGPT web attach, coherent Control Center and operator acceptance. These are product blockers, not requests for an entirely new architecture.

**Parallel research (separately gated):** real disposable sandboxes, CUA Spaces, SPACE target/command, independent tenant packaging and product pricing.

**Not authorized by this plan:** changing production DNS, purchasing .tech, migrating the fleet, retiring vendor DC, inventing a hosted tenant service or weakening GitHub merge policy.

## 9. Definition of done for each work package

A work item closes only with: intended user journey; owner and source change; exact commit; required unit/negative/integration tests; source/CI status; applicable release and installed readback; actual client E2E; audited recovery/rollback outcome; and updated canonical docs/issue. Mark **not applicable** explicitly where no deployment exists rather than claiming a test was performed.

Treat PR #216 as documentation-only until a separate implementation head actually produces and proves the demo. Product vision approval and feature implementation are independent stages.
