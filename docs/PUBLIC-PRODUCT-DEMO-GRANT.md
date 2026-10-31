# Commander public product demo — grant-ready delivery contract

Status: implementation specification, not live proof. Domain purchase and DNS intentionally deferred.
Date: 2026-10-18. Owner: GroepOnline/chefgroep-commander.

This is an optional narrow application of the [complete Commander product vision](PRODUCT-VISION.md) and [real UX contract](PRODUCT-EXPERIENCE.md). Its sandbox implementation follows [product delivery gates](PRODUCT-DELIVERY.md); source-level sandbox mocks or a static product page do not satisfy the grant or broad M5 readiness.

## Goal and actual product

Ship a **real usable Commander product surface**, not a grant-only landing page, redirect or fictional command transcript. A prospective user must be able to initiate a bounded command in an **isolated ephemeral target**, inspect typed stdout/stderr and exit status, explore workspace files, view an execution history and see the relevant policy/audit receipt. Deploy initially to an existing authenticated staging hostname; only attach a new .tech domain after end-to-end acceptance.

## Current owners and reuse

- `packages/operator-web`: existing operator UI; extend rather than create a second control product.
- `commander-gateway` (existing package): authenticated HTTP/MCP control surface; same-origin frontend backend-for-frontend only where required. Keep device policy and audit in Commander.
- `packages/targets`: explicit provider-neutral disposable target, use Daytona only behind existing approved adapter; keep vendor token server-side.
- `packages/execution`, `packages/files`, `packages/audit`: reuse typed execution/file/audit contracts.
- `docs/ALPHA-DELIVERY.md`: internal operator alpha has separate acceptance. This public demo must not imply alpha vendor retirement or production fleet acceptance.
- Open CUA Spaces PR #215 remains parallel and **not** a prerequisite for this grant demo. Public demo does not get GUI/desktop authorization.

## Non-negotiable boundary

**Never route anonymous visitor traffic to the actual ChefGroep fleet.** Visitor identity and demo capability must not map to a privileged operator/device. Do not expose tailscale, SSH, personal home folders, internal repository credentials, internal audit, auth secrets, or the default Commander gateway to anonymous traffic. Do not accept a caller-specified device ID/provider endpoint. Do not accept `target.prepare` unrestricted inputs from the public UI.

The public demo uses dedicated sandbox identity, allowlisted image/template and fresh ephemeral workspace. Prefer a preprovisioned isolated pool or a verified provider-neutral disposable sandbox; it must fail closed if unavailable. No real cloud/API/CI secrets in the sandbox. Bound sessions by user, IP and global quota, command runtime, output size, filesystem scope, wall clock and spend. Disable outbound network and privileged execution by default. Ensure cleanup on expiry, failure and cancel. CSRF, CSP, cookie policy, rate limiting and audit redaction are required. Never claim full multi-tenant production capability before isolation tests.

## Proposed user experience

1. **Public overview**: 2–3 concrete product use cases, architecture, supported target types and a visible `Launch live demo` action; no claims that an unimplemented feature is live.
2. **Bounded sandbox session**: instant explanatory preview then real short-lived session. User sees active status and remaining limits. No credentials needed for carefully rate-limited disposable demonstration; authenticated users may have separate richer capabilities later.
3. **Workspace explorer**: synthetic read-only sample project, file browser and selected permitted read/search operations. No private repository mounting.
4. **Command runner**: small allowlisted commands (`pwd`, `ls`, `cat README.md`, `node --version`, optional example test command); stream real output, exit code, duration, runtime identity and error states. All commands enforce profile-specific argv policy on server side. No arbitrary shell in first public release.
5. **Evidence panel**: show correlation ID, timestamp, explicit disposable target class, sanitized audit and elapsed time; label live vs illustrative content. Link exact product version and public documentation.
6. **Trust/help**: product docs, security boundaries, source/provenance details and feedback, without leaking internal paths.

## Implementation slices and gates

### A. Contract & threat model
- Enumerate existing operator web routes and gateway interfaces; select a same-origin integration that does not bypass auth/policy.
- Introduce separate `public_demo` principal/capability and strict route + target allowlist. Add schema contracts for session start, permitted task, file list/read, event stream, cancel, session state and expiry.
- Failure cases specified: provider unavailable, capacity exhausted, TTL, cancellation, rate limit, malformed request, backend restart and disallowed command.

**Pass:** unit and integration tests prove anonymous requests cannot discover or reach a real fleet device; all forbidden commands fail without spawning.

### B. Functional end-to-end sandbox
- Service-side single-use session allocation with idempotency key, expiry, global/per-principal spend budget and guaranteed cleanup.
- Provider contract returns opaque target identity; session ties all subsequent requests to that disposable target, never user-supplied device identities.
- HTTP/SSE progress emits actual bounded execution and matching persisted receipt. Redact and size-limit output.

**Pass:** test runs real allowed command and file read on disposable target; denial and expiry are reproduced; no leftover target after cancel/timeout; logs show no token/path exposure.

### C. Frontend & product content
- Responsive desktop/mobile interface in existing `packages/operator-web`; minimal dependencies. Design route `/demo` and information architecture `/`, `/how-it-works`, `/security`, `/docs`.
- Loading, empty, unavailable and retry states; keyboard navigation and screen-reader labels.
- Ensure visual claims reflect verified backend capabilities; a static mock/demo alone is not eligible as working product.

**Pass:** real browser interaction on mobile/desktop and smoke tests for happy/error path; no simulated output presented as live.

### D. Deployment & acceptance
- Stage on existing infrastructure and hostname; isolate runtime, state, budgets and OAuth resources from production fleet. Publish immutable SHA/digest for frontend and sandbox service.
- Run authenticated and unauthenticated HTTP smoke, CSP/CSRF checks, public demo start/run/read/stop, concurrency and resource ceiling checks. Capture a neutral proof video and redacted receipts.
- Switch only after stage passes, with rollback target and monitoring (availability, demo success, capacity, spend, abuse).

**Pass:** independent outside-network public browser can load product and complete permitted live flow; an operator observes a cleanup receipt and version/provenance. A page returning 200 by itself is **not** acceptance.

### E. Deferred domain and application
- Defer registrar purchase, DNS, brand redirect/migration and paid services. When working stage is proven, check .tech registrar price including renewal, buy only with billing approval, bind chosen apex or `www` as actual primary product origin; no redirect-only entry.
- Prove end-to-end working app at .tech, HTTPS and canonical URLs, screenshots/video, project ownership, applicant eligibility, and 24-month grant retention obligation. Submit exactly once through official `https://noexcuses.get.tech/` flow prior to 2026-12-15, with receipt retained in existing Neon CRM.
- Avoid a hardcoded domain anywhere in core; public host config belongs in deployment.

## Delivery order / ownership / dependencies

1. Audit operator-web and gateway public API; implement dedicated demo capability + negative security tests.
2. Finish real ephemeral sandbox and resource-budget lifecycle (blocking capability).
3. Connect responsive operator UI and execute full E2E flows.
4. Deploy isolated stage and prove public route, real command, no fleet reach, cleanup, digest and rollback.
5. Only then choose/pay for .tech, publish primary production host and apply.

## Regression matrix

| Check | Required result |
|---|---|
| Anonymous requests to existing internal `/mcp` | 401; no new session/target |
| Visitor-supplied `device_id` | rejected; cannot route to fleet |
| Non-allowlisted command and outbound network | refused before execution |
| Invalid/expired session | denied; no side effects |
| Replayed session-create request | idempotent within same owner; no double spending |
| Provider shortage/outage | explicit UI failure and no partial resource leak |
| Real allowed command + file read | typed result, redacted audit, matching target session |
| Cancel + TTL | cleanup confirmed on provider; spend accounted |
| Two unrelated visitors | no cross-session file/audit access |
| Restart and deploy rollback | integrity maintained; no orphaned privileged sessions |
| Accessible mobile UI | working keyboard navigation and understandable errors |
| Grant proof | product genuinely operating on primary .tech origin, not redirect |

## Known open work

- Actual current release/CI/remote-route health must be checked against fresh evidence, not old chat snapshots.
- CUA Spaces #215 and other open PRs remain separate; do not merge them into grant scope.
- Registration prices change; prior $9.99 first year and $49.20 renewal on Cloudflare are quotes, not authorization to buy.

This is a scoped implementation contract, **not proof of working demo or deploy**.
