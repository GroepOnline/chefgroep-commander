# Commander Control Center — product and interaction specification

> **Status:** target UX; does not assert implementation. Companion to [PRODUCT-VISION.md](PRODUCT-VISION.md). Existing product surfaces are `packages/operator-web`, `packages/gateway/ui` and the [ChatGPT MCP App](CHATGPT-APP.md). Implementation reuses these; do not create an independent shadow backend.

## 1. Experience promise

**Operate the right machine with the right authority, know exactly what happened and recover without guesswork.** Present five questions clearly throughout the product:

1. **Where?** Device or sandbox, enrollment identity, workspace, version and connection.
2. **Who?** Human/agent principal and delegated grant.
3. **What?** Intended action, scope, budget and expected effect.
4. **Did it happen?** Typed output, correlation ID, effect state, independent verification.
5. **Can we undo it?** Pre-image/snapshot/revert eligibility, side effects and safe next step.

## 2. Information architecture

| Navigation | Purpose | Content and primary action |
| --- | --- | --- |
| **Overview** | What is healthy, pending or blocked? | Connected vs trusted vs healthy vs converged counts; recent runs; pending approvals; alerts |
| **Machines** | Manage explicit real devices | Enrollment/fingerprint, OS/agent identity, last seen, route, active sessions, release; inspect/select |
| **Workspaces** | Find and inspect bounded roots | Root, repository, commit, dirty state, files, hashes, reversible changes; open workspace |
| **Sessions & Jobs** | Run, observe and recover | Job owner/target/start, stdout/stderr cursors, cancel, timeout, effect and verified status |
| **Tasks** | Follow multi-step bounded work | Steps, current budget, dependencies, verification and compensation chain |
| **Computer** | Observe/input on approved desktop | Live-permitted screenshot, explicit window binding, consent, step execution and stop |
| **Sandboxes** | Isolated disposable compute | Provider/profile/template, fresh target, expiry, quota, owner, destroy/cleanup receipt |
| **Access** | Who may act on what? | Identity, memberships, capability grants, consent, expiration, revocation |
| **Audit & Evidence** | Explain what really happened | Search redacted events, correlation IDs, receipts, source/digest, readback, export when authorized |
| **Releases** | Know what is installed/running | Desired vs installed vs active version+digest, canary rings, drift, rollback eligibility |
| **Settings** | Configured connectors and defaults | OAuth issuer/resource, allowed ingress, providers, policy profiles, personal UI preferences |

Only show destinations whose backend capabilities are **verified as enabled**. Unsupported modules appear as explicitly labeled roadmap content outside operational navigation, not clickable controls that lie.

### Product shell

```text
┌────────────────────────────────────────────────────────────────────────────┐
│ Commander   [Organization / deployment]  [Target context]  [Search]  User │
├────────────────┬───────────────────────────────────────┬───────────────────┤
│ Overview       │ Work / page context                   │ Evidence / detail │
│ Machines       │                                       │ Actor & grant     │
│ Workspaces     │ DEVICE: enrolled / reachable          │ Target identity   │
│ Sessions/Jobs  │ SOURCE: active SHA + digest           │ Budget & outcome  │
│ Tasks          │ Workspace / tabs / actions            │ Audit timeline    │
│ Computer       │                                       │ Recovery          │
│ Sandboxes      │ Real stdout / files / screenshot      │ Approval          │
│ Access         │                                       │                   │
│ Audit          │                                       │                   │
│ Releases       │                                       │                   │
└────────────────┴───────────────────────────────────────┴───────────────────┘
```

On iPhone, this becomes a single scrollable content column with switchable **Context / Activity / Evidence** sections. Do not shrink three panes to unreadable sizes. A fixed, clearly labeled safe **Cancel/Stop** action is allowed only when supported by the session contract.

## 3. Fleet and device overview

The first screen must not present one ambiguous "online" badge as total system truth. For each row distinguish:

- **Enrollment:** pending / admitted / revoked.
- **Identity:** device ID and verified public-key fingerprint; hostname is a label.
- **Connectivity:** connected / last seen / offline / unreachable.
- **Execution adapter health:** healthy / stale / missing / degraded.
- **Desired vs installed vs running release:** version, source SHA, native digest and artifact digest with provenance links.
- **Current work:** active sessions, running jobs, recent terminal outcome and allowed capabilities.
- **Operator action:** inspect first; only offer execution if a real grant and live adapter state allow it.

Mismatches and unknown values should never be hidden behind optimistic color. Source: [fleet visibility contract](FLEET-VISIBILITY.md).

## 4. Sessions, jobs, tasks and workspaces

### Session detail

Show a stable `device_id/session_id`, owner, authenticated caller, workspace root (redacted if necessary), cwd, creation/expiry, capability profile, active process groups and restart guarantees. A session cannot migrate between devices. "Reconnect" means reattaching to a still-owned live session, never unverified PID adoption.

### Job/terminal view

Header: exact device/target; initiating actor; action/correlation ID; started/duration; budget; **execution** state and **verification** state separately.

Body: streaming stdout/stderr with bounded cursor pagination, explicit truncation notice, exit code/signal, downloadable *redacted* evidence where authorized, and trustworthy timestamps. A failed transport read is not automatically a failed process.

Actions: **Cancel** (if process owner and permissions permit), **Copy redacted reference**, **Inspect affected workspace**, **Re-run** only when idempotency/side-effect preconditions explicitly allow it. Never provide unconditional auto-retry.

### File explorer

Readable root and current revision; tree/search, source/git status, file preview and selected diff. Writes require optimistic concurrency / expected hash; show before/after and guarded revert. No local filesystem access outside the granted root, even if the UI hides a path.

### Task detail

A timeline with each step's effect and verification; dependent actions blocked on missing proof; explicit partial failures and compensation receipts. A "Task completed" banner requires the task's completion predicate, not merely successful scheduling.

## 5. Command runner UX

1. **Choose target:** existing named device or separately provisioned disposable target.
2. **Choose workspace/profile:** show effective cap and budget (not client-proposed permission).
3. **Compose task:** examples for beginners; developers can use typed approved arguments. A free-text prompt may request work but not expand policy.
4. **Review:** target, actor, allowed paths, effect class, expected duration, any approval, provider spend.
5. **Execute:** idempotency key and single accepted operation; show streaming progress with latency states.
6. **Verify:** readback, typed exit/state and audit; never equate exit code zero with every external side effect being proved.
7. **Recover:** guarded rollback, cancel or targeted follow-up action.

Dangerous mutations, deployment, payment, external send or privileged target changes require clearly appropriate explicit authority. A UI click must not silently broaden a preexisting grant.

## 6. The Computer surface

This is a deliberately high-trust experience, not a generic remote browser that can click anything by default.

- **Observation first:** choose an approved active desktop/window, obtain a session-bound capture with timestamp and source. Wayland portal denial stops capture.
- **Action review:** proposed click/type/keypress, affected window, pre-action snapshot, purpose and allowed scope.
- **Consent:** human approval where the permission model requires it, not inferred from `/mcp` connection.
- **Execution:** one bounded GUI action tied to attested window/session; update post-action screenshot and effect evidence.
- **Emergency stop:** revoke active GUI authorization and show whether queued actions were cancelled or state remains unknown.
- **Privacy:** redaction/hidden sensitive areas, no screenshot feed in generalized audit logs, short retention.

`CuaComputerExtension` is the trust/policy layer. Optional `cua-spacesd` transport in [#215](https://github.com/GroepOnline/chefgroep-commander/pull/215) is **not** user approval or backend takeover. SPACE command transport [#214](https://github.com/GroepOnline/chefgroep-commander/pull/214) is different: it executes in separate sandboxes. No automatic desktop or machine takeover.

## 7. Sandbox/Spaces surface

A standalone user story: "Give me a fresh safe place to test this code without touching any of my computers."

Show an immutable provider/profile/template, caller identity, TTL, egress policy, quota and budget before creation. After provisioning show actual target status, code/file workspace, bounded terminal, remaining time, cost/usage and explicit cleanup receipt. A provider outage must **not** silently redirect execution to a personal laptop or real server.

A screenshot or demo video is not product acceptance. The real browser must issue a genuinely authorized command and inspect its resulting output on that disposable target. The early public grant demo is a narrow implementation of this journey; its security requirements live in [PUBLIC-PRODUCT-DEMO-GRANT.md](PUBLIC-PRODUCT-DEMO-GRANT.md).

## 8. Access and identity UX

### Roles (conceptual UI, actual grants enforced server-side)

| Role | May inspect | May execute | May grant/revoke | May see full audit |
| --- | --- | --- | --- | --- |
| Viewer | Allowed resources only | No | No | Limited redacted events |
| Operator | Granted devices/workspaces | Explicit capability and budget | No unless separately granted | Scope-limited |
| Owner/admin | Deployment-defined | Only with actual execute grant | Within configured scope | Within deployment policy |
| Agent/service | Token-scoped bounded target | Token-scoped capabilities | No implicit delegation | Own/request-scoped events |
| Public demo visitor | Disposable sandbox only | Tiny allowlist and quota | Never | Own sanitized receipt |

Role names alone do not imply permissions. **Policy decides server-side**. An administrator looking at a device still needs the appropriate action grant if the deployment contract says so.

Show client display name, requested OAuth resource/audience, selected scope, device, expiry and revocation mechanism. Distinguish human browser session, MCP bearer and sandbox API token; do not expose any token to HTML/widget.

## 9. ChatGPT App experience

The ordinary ChatGPT web interface should support a grounded, minimal sequence:

1. Discover the first-party Commander App (canonical registered app ID).
2. Complete OAuth and confirm requested resource. No stdio transport, no paid/work-tier-only dependency and no laptop relay for normal web chat.
3. Render `machine.workspace.inspect` or existing workspace metadata as an MCP Apps card if the host supports it; text-only clients receive useful structured data.
4. Present a selected explicit device, repo/root/dirty state and proposed bounded action.
5. Invoke real approved tools; show result and audit/verification.
6. Revoke/expire and confirm denial of subsequent requests.

The real acceptance gate is **human successful connection + action from ordinary ChatGPT web**. Successful OAuth metadata probes, eight listed tools or a local MCP mock alone do not prove this journey. Follow [CHATGPT-APP.md](CHATGPT-APP.md), [#55](https://github.com/GroepOnline/chefgroep-commander/issues/55) and [#191](https://github.com/GroepOnline/chefgroep-commander/issues/191).

## 10. Onboarding experience

The first-party user journey after product readiness:

1. Install a pinned release on a supported machine; verify checksum, provenance and version.
2. Start the isolated `commanderd` service and show a device fingerprint / pairing code with exact enrollment target.
3. An authorized operator reviews and admits the device. The UI separates enrolled identity from active connection.
4. Choose a scoped workspace; grant read first, execute separately.
5. Perform an actual read-only inspection, then a bounded allowed command.
6. Inspect typed result and audit receipt; rehearse safe revoke and rollback if applicable.
7. Optional: register a separate remote ChatGPT App client; confirm end-to-end action.

For external deployments, do not require hard-coded ChefGroep Auth, ChefFactory signing or ChefGroep hostnames. Those are injected deployment/adapter policy.

## 11. Empty/loading/error states

| Situation | Text the operator must understand | Behavior |
| --- | --- | --- |
| No devices | "No approved machines enrolled" | Offer scoped enrollment guide, not a fake sample production machine |
| Device offline | "Last seen <timestamp>; no active route" | Inspection of last evidence only; disabled execution |
| Agent missing | "Device connected, execution adapter unavailable" | Distinct from network offline |
| Wrong role | "You have inspect but not execute scope" | Safe denial, link to grant request |
| Token expired | "Session expired; reconnect" | Never replay a previous side-effecting command |
| Provider at capacity | "Sandbox unavailable; no target created" | Backoff only where safe; no fleet fallback |
| Job not observed | "Outcome unknown after transport interruption" | Offer authoritative readback, not "failed, retry" |
| Rollback unavailable | "No verified pre-image/revert contract" | Do not display an actionable Revert button |
| Device restart | "Prior live session lost" | Keep persisted terminal history; do not falsely attach |
| Artifact mismatch | "Installed, running and desired hashes differ" | Block ready/green status, link provenance |

## 12. Design system and accessibility

Use understated operational UI: consistent spacing, typography, calm hierarchy, high-contrast semantics, real tabular numerals and source-backed status labels. Never use a wall of bright chips to mask weak state. Mobile targets 320px and wider, touch targets at least 44px, keyboard-only critical actions, visible focus, correct labels and screen reader interpretation of asynchronous output. Honor reduced-motion and dark/light system preferences.

Terminal output must be capped, searchable without leaking extra audit content, and not cause a full-page rerender on each chunk. Avoid gratuitous animations in a live incident. Actions requiring approval display the actual actor/target/scope before acceptance.

## 13. Golden end-to-end UX scenarios

| ID | Journey | Required observed evidence |
| --- | --- | --- |
| UX-01 | Fresh operator enrolls and inspects | Fingerprint approval, device identity, read-only workspace result |
| UX-02 | Browser runs bounded command | Real streamed output, exit state, audit link and exact target |
| UX-03 | Agent is denied outside scope | Zero side effects and explicit policy rejection |
| UX-04 | User edits file and reverts | Expected hash, pre-image, verified readback and guarded revert |
| UX-05 | Job survives browser disconnect | Correct device-owned state/cursor reattachment while daemon remains active |
| UX-06 | Daemon restart during live job | Honest `lost` state and terminal evidence; no fabricated recovery |
| UX-07 | Human ChatGPT web OAuth flow | Real app discovery, inspect, action, revoke/denial |
| UX-08 | Approved GUI screen/action | Consent + window/snapshot binding + before/after receipt |
| UX-09 | Disposable sandbox run and expiry | Provider receipt, allowed output, cleanup and zero fleet access |
| UX-10 | Mobile incident triage | Accurate offline/unknown states and safe action via touch/keyboard |

This is the **interaction contract** to implement using the existing frontend and gateway. Real UI status comes from the protocol, not authored marketing copy.
