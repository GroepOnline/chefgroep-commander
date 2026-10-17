# ChefGroep Commander — complete product vision

> **Status:** product north star / design proposal, **not** evidence that the described experience is already shipped. Checked against repository source on 2026-10-18. Source version on main: \`0.3.4\`; latest published release observed: [v0.3.3](https://github.com/GroepOnline/chefgroep-commander/releases/tag/v0.3.3). A release is not an installed runtime, a vendor-off canary, or successful ChatGPT attachment.
>
> **Authority:** [Architecture](ARCHITECTURE.md), [Security](SECURITY.md), [Operating model](OPERATING-MODEL.md), accepted ADRs and [engineering roadmap](ROADMAP.md) govern implementation. [STRATEGY](../STRATEGY.md) governs near-term priorities. This document defines product intent, user value and sequencing; it does **not** silently replace an ADR or authorize a production cutover.
>
> **Companions:** [product experience](PRODUCT-EXPERIENCE.md), [delivery and proof gates](PRODUCT-DELIVERY.md), [bounded public demo](PUBLIC-PRODUCT-DEMO-GRANT.md).

## 1. One-sentence product

**One trustworthy execution plane for every agent, every authorized computer and every bounded workspace — operated by people, exposed to AI through one stable contract, and proven by receipts rather than promises.**

Commander is a **first-party, model-agnostic distributed execution substrate**, not a chatbot, not another cloud IDE, not a fleet-wide root shell, and not a relabelled Desktop Commander. It makes computers usable by AI **without surrendering machine authority to a prompt, a model vendor, or a remote SaaS dependency**.

The primary user outcome is simple: **choose the right authorized target, perform bounded real work, understand exactly what happened, and safely continue or recover.**

### The strategic bet

AI models increasingly propose plans and edits, but the hard problem in production is **governed execution**: identity, target ownership, persistent jobs, permission boundaries, effects, session continuity, audit, reversibility and trustworthy release provenance. Commander owns those hard edges. Models and orchestrators remain replaceable clients.

One implementation powers three complementary surfaces:

| Surface | User promise | Owner |
| --- | --- | --- |
| **Commander Runtime** | Execute and inspect on explicit enrolled devices or provisioned targets, with typed receipts | \`commander-gateway\`, \`commanderd\`, protocol/policy/session packages |
| **Commander Control Center** | Visually operate machines, sessions, workspaces, jobs, access and recovery | Existing \`packages/operator-web\` / gateway UI, using the same contracts |
| **Commander Connect** | Connect ChatGPT, Cursor, Codex, Pi, Claude, CLI, SDKs and future harnesses without inventing another engine | MCP/HTTP/stdio ingress and app adapters |

**Computer Use** and **Sandbox Spaces** are optional capability families attached to the same Runtime and Control Center. They are not a second trust root.

## 2. Who Commander serves and in what order

| Priority | Persona | Job to be done | What success feels like |
| --- | --- | --- | --- |
| P0 | ChefGroep operator / founder | Run, inspect and repair a known machine from a trusted browser or ChatGPT session | Named device, correct rights, useful result, verifiable rollback |
| P0 | ChefGroep coding agents | Execute bounded code/tests/files against controlled resources | Stable calls, deterministic outputs, no secret leakage, recoverable jobs |
| P1 | Small engineering / infra team | Share controlled access to machines and track who did what | Explicit memberships, permissions, approvals and audit |
| P1 | Developers building agent products | Integrate tools without creating their own execution server | Versioned HTTP/MCP/SDK contract, self-hosted option, truthful capability discovery |
| P2 | External organizations | Operate their own isolated devices, target pools and audit scope | Tenant isolation independently proven, upgrade/rollback and support |
| Later | Hosted managed customers | Buy convenience of hosting and support, not privileged access to ChefGroep fleet | Independent deployment, billing, quotas, recovery and privacy contract |

**Now:** win ChefGroep's actual internal use before claiming multi-tenant SaaS maturity. **Next:** an operator-friendly, externally reproducible standalone setup. **Later:** hosted teams, with separate tenant trust, billing and support gates.

## 3. The ten product principles

1. **A request is not permission.** A user prompt or agent plan is only intent. A verified principal, explicit target, grant, policy and budget authorize effects.
2. **One execution contract, many front doors.** MCP, ChatGPT App, operator web, CLI and API never implement incompatible independent shells or policy.
3. **Explicit target identity.** \`device_id\`, \`session_id\` and \`job_id\` are durable identity. PID is local. No silent default device or device/provider fallback for side-effecting requests.
4. **Private machines stay private.** The per-device daemon has no required public inbound port. An externally exposed gateway is authenticated; Tailnet transport alone is not identity.
5. **Correctness above agent speed.** Results distinguish planned, authorized, running, applied, verified, failed, denied, timed-out, cancelled, lost and unknown. A successful tool call is not necessarily a verified effect.
6. **Prefer reversible changes.** Workspace modifications use expected revision/hash, pre-image/snapshot, independent readback and guarded revert where supported. The UI must make unavailable rollback explicit.
7. **Model optional; execution universal.** No required OpenAI or other model, provider router, planning prompt, fleet scheduler LLM or inference service in Commander core.
8. **Isolated provider capacity is not an existing machine.** Daytona, SPACE and future providers create separate targets behind a policy-validated adapter. An explicit request for one host cannot transparently become a sandbox job.
9. **Show source-backed truth.** Source, CI, published artifact, installed bytes, active daemon and live client E2E are separate evidence levels. Never color an unknown state green.
10. **Small core, extensible edges.** ChefFactory, Brain, ChefShare, Status, Herdr, Kater and any future application integrate through contracts; none becomes a mandatory import or credential authority inside core.

## 4. Primary journeys: what a user will actually do

### A. A founder asks ChatGPT to inspect a server

1. In ordinary ChatGPT web chat, select the registered **Commander** first-party App. Do not require a Work-only mode, local stdio or laptop tunnel for normal use.
2. Complete OAuth to the configured Commander resource; show exactly which organization/role/target scope was granted.
3. Pick an **enrolled named device** and a workspace. Inspection is permitted only for the principal's allowed root and capability.
4. Read real device, release, workspace and session identity. Distinguish *unreachable*, *unauthorized*, *offline*, *untrusted* and *stale*.
5. Ask for a bounded action, inspect the requested target, effective scope and impact, approve if needed, then run.
6. See streaming progress, typed result, source version, audit reference and a guarded rollback affordance if the operation supports one.
7. Disconnect or revoke without losing the correct device-owned durable records. Do not suggest live PTYs survive an unexpected daemon restart without a proven owner/checkpoint contract.

### B. An agent edits code and verifies the outcome

1. The orchestrator/harness chooses explicit target/workspace and sends a \`machine.task\` or sequence of canonical actions with limits.
2. Commander checks identity, capabilities, expected workspace revision, time and resource budget.
3. \`commanderd\` supervises actual process groups and bounded output. For mutations, preserve pre-image/compensation evidence.
4. Return structured exit/result, output cursors, affected files, audit/mutation references and a distinct verification state.
5. If verification fails, expose tainted descendants and recovery evidence; never automatically retry an ambiguous irreversible effect on another route.
6. Higher-level experiment decisions, GitHub review and CI authority remain with ChefFactory/the source repositories, not Commander.

### C. A person wants a clean coding environment

1. Choose **new isolated sandbox**, not a real fleet device.
2. Provider-neutral \`target.prepare\` admits only approved provider/profile/template, workspace and TTL; credentials stay server-side.
3. Show sandbox owner, creation receipt, expiry, restrictions and available tools. Run one bounded command on that exact target.
4. End or expire session and verify provider-side cleanup. Report resource usage/cost rather than inferring teardown.
5. This is a post-M4 productization track; isolated R&D can progress without claiming fleet cutover or broad M5 readiness.

### D. A person needs remote computer/GUI actions

1. Choose a **specific existing desktop** with an approved active GUI session, or an explicitly provisioned desktop target.
2. Request fresh screenshot/observation under the desktop's actual consent and capability contract; Wayland portal denial never triggers a hidden X11 fallback.
3. Bind intended click/type/key input to an authorized window/snapshot/session, with visible human consent where necessary.
4. Display before/after observation and request/effect receipt; do not issue blind unbounded loops or infer human approval from merely connecting a transport.
5. \`CuaComputerExtension\`, Cua Spaces transport and SPACE command adapters are distinct layers. Their PRs and licenses must remain independently reviewed.

### E. An operator recovers from failure

Show the target's authoritative lifecycle, last verified result, cleanup/rollback eligibility, pending sessions and a safe deterministic next action. A network timeout yields **unknown**, not proof that a job never ran. On daemon loss, linked native jobs are **lost** unless a separately proven durable executor owns them; terminal records remain inspectable.

## 5. Architecture: one core, different callers, bounded providers

\`\`\`mermaid
flowchart TB
  subgraph Clients["Clients / presentation"]
    Web["Commander Control Center\nweb / mobile PWA"]
    Apps["ChatGPT App · Cursor · Codex\nPi · Claude · CLI · SDK"]
    Orchestrators["ChefFactory / user-owned\norchestrators (optional)"]
  end
  subgraph Ingress["Configurable ingress"]
    CF["Cloudflare Access/Tunnel"]
    OpenAI["OpenAI Secure MCP Tunnel\n(optional)"]
    Direct["Direct HTTPS / stdio"]
  end
  subgraph Commander["First-party Commander trust boundary"]
    Gate["Stateless Commander Gateway\nOAuth / bearer · identity · resource grants"]
    Policy["Policy · capability · budgets\nrouting · audit envelope"]
    DeviceIndex["Enrollment / device health\nexplicit route selection"]
    Fabric["Target Fabric\npolicy-validated providers (optional)"]
  end
  subgraph Existing["Existing enrolled devices"]
    Daemon["commanderd\nsessions · jobs · files · audit"]
    Host["Linux host (macOS/Windows later)\nprivate device capabilities"]
  end
  subgraph Sandboxes["Separately provisioned compute"]
    Provider["Daytona / SPACE / future adapter"]
    Target["Disposable target\nprivate runtime / TTL"]
  end
  Ext["Optional extensions:\nStatus · Brain · ChefShare · Kater · Herdr"]
  Web --> Gate
  Apps --> CF & OpenAI & Direct
  Orchestrators --> Direct
  CF --> Gate
  OpenAI --> Gate
  Direct --> Gate
  Gate --> Policy
  Policy --> DeviceIndex --> Daemon --> Host
  Policy --> Fabric --> Provider --> Target
  Gate -.-> Ext
\`\`\`

This diagram is the target decomposition, **not** an assertion that all components and edges are deployed.

### Trust/ownership boundaries

| Concern | Canonical owner | Not owned by Commander |
| --- | --- | --- |
| Request identity and execution policy | Gateway + device-side enforcement | LLM prompt/harness as authorization |
| Persistent PTY, process groups, file mutations, device audit | \`commanderd\` | Stateless gateway |
| Existing-device connection and explicit routing | Gateway/device registry with authenticated private transport | Cloudflare as device agent |
| Isolated compute provisioning | Optional target provider/TargetFabric | Device daemon on unrelated real host |
| Human web presentation | Operator-web same-origin client | Duplicated control backend |
| AI client UI and tools | Configurable MCP/HTTP adapters and ChatGPT App metadata | Separate ChatGPT execution engine |
| Agent planning, task decomposition, optimization experiments | Caller / ChefFactory | Commander core |
| CI scheduling/runners and repo merge authority | GitHub / ChefFactory / \`ci-runners\` | Commander |
| Product-wide status and cross-product observability | ChefGroep Status via redacted adapter | Shadow Status database in Commander |
| Artifact provenance and memory/evidence extension | Commander local receipt, optionally ChefShare/Brain | Mandatory external vendor callback |

## 6. Canonical domain model

Every surface must present the same concepts, not invent synonyms with new identity semantics:

| Entity | Contract |
| --- | --- |
| **Principal** | Authenticated user, service identity or agent client; no principal from user-supplied text alone |
| **Membership/role** | Deployment-configured context and permission source; externally replaceable, not ChefGroep Auth hard-wired to core |
| **Grant/capability** | Which device, workspace, operation, path, network class, time window and resource budget are allowed |
| **Device** | Enrolled machine with stable \`device_id\`, fingerprint, trust/enrollment, connectivity, adapter health and installed/running release identity |
| **Target** | Explicit existing device or separate provisioned capacity; unique identity, owner, provider and lifecycle |
| **Workspace** | Stable root, revision/hash/commit, allowed directory scope and mutation/snapshot references |
| **Session** | Device/target-bound actor context, cwd/env overlay, owner, TTL and permission lease |
| **Job** | Process-group execution with typed stdout/stderr cursors, exit state, cancellation, resource usage and audit |
| **Task** | Bounded multi-step operation subject to step/time/resources/policy and verification dependencies |
| **Receipt** | Source SHA/artifact identity when available, target identity, actor, action/operation ID, policy decision, effect state, verification/rollback refs |
| **Recovery** | Explicit outcome \`reverted\`, \`compensated\`, \`blocked\`, \`partial\`, \`lost\` or \`unknown\` with independent evidence |

The exact wire format is governed by \`docs/protocol/v1.md\` and existing schemas, not this table. Introduce new protocol fields through additive versioned contracts and tests.

## 7. Capability families — now, next and later

| Family | Product UX | Existing foundation vs missing acceptance |
| --- | --- | --- |
| **Machine control** | Execute, wait, stream, cancel, attach output, inspect resource identity | Native jobs/protocol present in source; prove installed runtime and on-target durability |
| **File system** | Read/search/diff/edit with concurrency guard and rollback | Contracts/tests exist; browser flows and remote acceptance must be proven |
| **Sessions and tasks** | PTY lifetime, cwd/env, durable records, bounded task plans | Owner of lifecycle is per-device; restart semantics must be shown faithfully |
| **Fleet and enrollment** | Add device, approve fingerprint, inventory, reachability vs health, rollout | Existing fleet/identity docs; UI/readback and installed proof are independent |
| **ChatGPT and MCP** | First-party app, OAuth consent, workspace cards, bounded actions | Gateway/app support exists; first-party real web attachment still requires #55 acceptance |
| **Operator Control Center** | Fleet, runs, workspaces, access, audits, updates, troubleshooting | Existing operator-web and gateway UI; complete multi-view product experience is proposed |
| **Computer Use** | Capture/input with window/session attestation and human approval | Screen/extension seams exist; CUA Spaces #215 is a draft opt-in transport, not live desktop proof |
| **Sandbox Spaces** | Prepare/use/dispose isolated compute, quotas and usage | Daytona target seams exist; SPACE commands #214 draft, live KVM/provisioning and cleanup unproven |
| **Organization/team** | Roles, invitations, device grants, teams, revocation, audit export | Single trusted operator alpha first; external tenant isolation not yet proven |
| **Distribution** | CLI/agent packages, documented install, health/release & rollback | Versioned artifacts available; independent user onboarding and hosted product remain future gates |

### State labels in every surface

**Source implemented**, **test verified**, **published artifact**, **installed**, **runtime verified**, **end-to-end user verified** are separate labels. A feature may satisfy one and fail a later one. Never display an "available" CTA from source code existence alone.

## 8. Product surfaces and distribution

### Operator web/PWA

Reuse and evolve \`packages/operator-web\` and existing gateway UI. The site is a *real client of the canonical API*. Desktop-first for engineering, iPhone-responsive for safe operator tasks; no app store required for a web clip/PWA. Full remote GUI interaction must be a deliberate separate capability, not forced into an unsafe mobile shell.

### ChatGPT first-party App

A selectable app in ordinary ChatGPT web with correct canonical app IDs, OAuth, resource discovery, bounded tool calls and MCP App workspace UI. The inline UI should enhance the conversation, not be the only interface: tool responses remain structured and correct without a rich card. ChatGPT Work is not a dependency. External consent and resource scopes stay explicit.

### CLI, SDK, API and integrations

One stable versioned contract, typed results and predictable error codes. Language-specific SDKs are convenience wrappers, not independent sources of policy. Publish a small start-here guide and examples for device inspection, bounded command, file mutation and replay-safe idempotency.

### Deployment models

1. **Internal private single-organization deployment (now)**: first-party host agent + gateway + trusted operator.
2. **Independent self-hosted team deployment (after parity and install hardening)**: own infrastructure, own identity provider, approved transports and upgrade path.
3. **Managed hosted service (future, conditional)**: own tenancy and data isolation, billing/quotas, service support and legal/privacy policies, no access to ChefGroep internal devices.

The repository is private today. Open-source licensing, commercial packaging and pricing are decisions to make later after reviewing donor/SPACE/CUA third-party obligations. Do not advertise an open-source or SaaS edition that does not exist.

## 9. Technology and provider stance

- **Core:** lightweight \`commanderd\` (Rust/native), Node gateway/MCP and versioned protocol. No general-purpose web browser, PDF stack, AI model or Docker daemon requirement inside the headless core.
- **Transport:** private device network (Tailscale); optional Cloudflare ingress, OpenAI Secure MCP Tunnel or direct secured HTTP/stdio on the **client side**. Device daemons remain private.
- **Identity:** pluggable OAuth/OIDC or bearer for trusted loopback where allowed; human browser cookie auth is not the same secret as MCP bearer.
- **Compute:** existing hosts and ephemeral targets are distinct. Daytona is one adapter; [SPACE #214](https://github.com/GroepOnline/chefgroep-commander/pull/214) is experimental opt-in; provisioning is bounded by policy and owner.
- **GUI:** \`CuaComputerExtension\` and [Cua Spaces transport #215](https://github.com/GroepOnline/chefgroep-commander/pull/215) remain separate from command execution. Never infer GUI permission from bearer transport.
- **Third-party licenses:** pinned upstream reference is a donor, not a service dependency; never copy FSL-1.1-MIT or AGPL code through an adapter without licensing review.
- **Release:** immutable exact-SHA artifacts, target-specific native digests, provenance/attestations, staged canary/rollback and independent installed/live receipt.

## 10. Experience principles

The UI should optimize *clarity under incident pressure*, not impressiveness in screenshots:

- **At a glance:** "What machine am I controlling? Is it actually reachable? What version is running? What am I authorized to do?"
- **Before action:** identity, target, workspace, limits, expected side effects and approval requirements.
- **During action:** reliable progress and remaining budget; distinction between connected UI and continuing device-owned job.
- **After action:** typed result, independent verification state, audit link, affected files and availability of guarded revert.
- **On error:** explicit unreachable/unauthorized/unknown/partial/expired/revoked/lost; recovery option tied to facts.
- **On phone:** useful status, approve/deny, safe cancel and inspect; do not fake a desktop environment in a cramped viewport.

Full screen specifications and accessible states live in [PRODUCT-EXPERIENCE.md](PRODUCT-EXPERIENCE.md).

## 11. Trust, privacy and economics

**Security:** capability based, least privilege, private per-device agent, no public inbound device ports, signed enrollment/leases, resource budgets, taint-aware verification, pre-image for destructive edits, redacted audit and explicit secret grants. "Blocked command" regex is UX help only, never containment.

**Privacy:** no unexpected vendor telemetry, analytics or hosted callbacks in core. Internal service metrics may be exposed to the operator within the authorized boundary; third-party analytics would need a separately approved opt-in policy.

**Business model hypotheses, not product commitments:**

| Edition | Possible value capture | Gate |
| --- | --- | --- |
| Personal self-hosted | Paid support / convenience only if defensible; free/community licensing undecided | Reproducible packaging and license decision |
| Team self-hosted | Device/team/access features, enterprise support or seat/license | Roles, revocation and isolated team acceptance |
| Managed hosted | Subscription plus transparent usage for ephemeral compute | Tenant isolation, abuse control, SLO, billing and customer support |
| Enterprise | Deployment policy, audit/export, SSO, compliance and SLA | Proven enterprise controls and independent security review |

Do not set prices, advertise compliance or promise 99.9% uptime without real measurement. Hosted compute charges must use actual provider usage; no hidden fallback into another account.

## 12. Product scorecard (proposed targets, NOT reported measurements)

| Measure | Initial acceptance target |
| --- | --- |
| Unauthorized durable execution | **0 allowed** in all denial/adversarial suites |
| Real first-party ChatGPT journey | **1 complete** OAuth → discover → inspect → bounded action → receipt → revoke |
| Traceability of mutating operations | **100%** contain actor, target, correlation ID and effect state |
| Unbounded or orphaned public demo resources | **0** after TTL/cancel reconciler window |
| Public demo success | End-to-end browser can run a *real* allowed action and read matching audit |
| Device/source confidence | No green "running desired release" without source+artifact+active-digest match |
| First external developer onboarding | Complete install → enroll → connect → bounded action without ChefGroep-only bootstrap |
| Operability | Unknown/offline/denied/lost are never silently converted to success |

Product telemetry must remain compatible with the no-unexpected-egress policy. Record scorecard evidence locally or in an explicitly approved service, with secret-free fields.

## 13. Sequencing and product maturity

**Gate 0 — Trustworthy foundation / M4:** exact artifact and release provenance, source/CI trust, installed canary, vendor-off parity and rollback, ring rollout and client attachment evidence.

**Gate 1 — Usable unified experience:** one Control Center + real ChatGPT first-party App on the same gateway; enrollment, targeted work, history, authorization and incidents feel coherent.

**Gate 2 — Safe computer control:** approved GUI session, attested screenshot/input and consent; SPACE/CUA are explicitly reviewed optional adapters.

**Gate 3 — Controlled sandboxes:** provider-neutral disposable compute with cleanup, quota, idempotency, provenance and E2E evidence, without host/fleet authority leakage.

**Gate 4 — External productization:** self-hosted install, tenant separation proof, docs and compatibility; only then evaluate managed hosting and business plans.

Research spikes can proceed in parallel; **do not generalize experimental M5 enablement into production until M4 acceptance and each adapter's own gates are satisfied**. The optional [.tech grant demo contract](PUBLIC-PRODUCT-DEMO-GRANT.md) may reuse an isolated sandbox *after* its proof gates, but the funding deadline does not change trust boundaries.

See [PRODUCT-DELIVERY.md](PRODUCT-DELIVERY.md) for implementable milestones and owner/verification matrices. Existing \`ROADMAP.md\` stays the engineering history/architecture roadmap.

## 14. What we will explicitly not build

- A new AI model, model-router, universal prompt engine or ChatGPT replacement inside Commander.
- A second execution backend for ChatGPT, CUA, Herdr, CI or each provider.
- A public root shell against ChefGroep fleet or automatic access to founder machines.
- Ambient access to connected GitHub, production secrets or personal workspaces from a sandbox.
- A silent agent choosing a different real machine after failure.
- "Resumed" live sessions that cannot be proved durable after daemon restart.
- A grant-only mocked product presented as a working command environment.
- A parallel Status, CRM, CI scheduler or release authority embedded in the execution gateway.
- A rushed open-source/managed-SaaS promise ahead of licensing, tenant isolation, billing and release proof.

## 15. Decision register

| Decision | Current disposition |
| --- | --- |
| First-party, model-neutral execution substrate; MCP is a facade | **Established architecture** |
| Device state belongs to \`commanderd\`, gateway stateless | **Established architecture** |
| Private devices, explicit target addressing and capability policy | **Established architecture** |
| M4 vendor-off evidence before general M5 rollout | **Established engineering sequence** |
| Product name and Control Center information architecture | **Proposed presentation; no new trust root** |
| CUA Spaces and SPACE execution | **Draft, gated optional adapters (#215/#214), not live acceptance** |
| Public sandbox product demo, domain and application | **Proposed; domain purchase deferred** |
| Team/self-hosted/hosted editions and monetization | **Research hypotheses, not shipped products** |

Maintain this document alongside the [strategy](../STRATEGY.md), [architecture](ARCHITECTURE.md), [security](SECURITY.md), [ChatGPT App contract](CHATGPT-APP.md), [fleet visibility](FLEET-VISIBILITY.md) and [engineering roadmap](ROADMAP.md). Changes that alter core contracts require an ADR and tests before any release.
