# Commander delivery plan — P0 through P6

Prepared 2026-10-23 against `main@35922c7ef55803c789125cf6e036dc8c571d2f37`
(source `package.json` `0.3.3`, published release v0.3.3). This is an executable
sequencing plan, not a deployment receipt. Authoritative boundaries remain
`docs/ARCHITECTURE.md`, `docs/SECURITY.md`, `docs/ROADMAP.md`, `docs/RELEASE.md`,
`docs/MIGRATION.md`, `docs/CANARY.md` and the delivery gates in PR #216
(`docs/PRODUCT-DELIVERY.md` on `docs/public-product-demo-grant-2026`).
Umbrella issue: #217.

## 0. Verified baseline

| Layer             | Observed 2026-10-23                                                                                      | Status                                          |
| ----------------- | -------------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Source            | `main` `35922c7`, version `0.3.3`                                                                        | M4 execution core substantially landed          |
| Releases          | v0.3.1–v0.3.3 published; GHCR attestation fixed (#204); nightly read-only publication probe (#194)       | Publication ≠ installed/active proof            |
| ChatGPT ingress   | OAuth tool discovery + connect skill landed (#205); App-ID/CIMD normalization open in #223               | No ordinary ChatGPT web E2E yet                 |
| Computer surface  | CUA Driver extension landed (#206); Cua Spaces transport #215 draft; SPACE commands #214 open            | Mock-level only; no live GUI admission          |
| Vendor retirement | CHE-199 / issue #188 open; vendor-off canary and rollback unproven                                       | Hard blocker for fleet claims                   |
| Working tree      | `scripts/ci/native-gateway-smoke.mjs` and `tests/ingress/openai-runtime.test.mjs` dirty on this checkout | Pre-existing local edits; not part of this plan |

## 1. Critical path

```text
P0 release truth + vendor-off canary/rollback  ──►  P1 ChatGPT web parity
        │                                               │
        ├─► P4 sandbox/provider admission               ▼
        │                                          P2 Control Center
        ▼                                               │
   P3 standalone packaging                        P5 public demo ──► .tech grant
                                                      │
                                                   P6 external install
```

P0 is the only lane that gates production truth. P1, P2, P4, and research may
advance in parallel on isolated capacity, but none may claim production
readiness before P0 exits.

## 2. P0 — Release and runtime truth (blocks everything fleet-facing)

Goal: one enrolled canary device runs an exact immutable release with vendor
Desktop Commander stopped, proves parity, then rolls back with receipts.

1. Land in-flight CI/release hardening: #225 (OCI fallback lane), #219
   (isolated wiki/video dependency lock).
2. Execute the CHE-199 procedure in
   `docs/plans/2026-09-17-che-199-vendor-off-execution.md`:
   - fresh host admission: UTC timestamp, Tailscale identity, SSH hostname/arch,
     installed release path, source SHA, artifact + native digests, unrelated
     workloads to preserve — historical September host state is not input;
   - before/after endpoint inventory; prove or disprove any
     `mcp.desktopcommander.app` fallback in canary clients;
   - vendor stop on canary only; parity run (command, file inspect, bounded
     task, session, audit); bounded tested rollback; post-rollback smoke.
3. Then staged rings per `docs/MIGRATION.md`; untrusted/offline devices stay
   exceptions, never counted healthy.

Exit: release SHA+digest receipt, installed/running readbacks, canary traces,
executed rollback receipt — all bound to one exact head. Issue #188 closes
only on this evidence.

## 3. P1 — First-party remote MCP and ChatGPT parity (issues #55, #191)

1. Merge #223 (canonical App IDs + scoped CIMD OAuth); verify on the live App,
   not just in source.
2. Prove one OAuth resource on the gateway: RFC 9728 metadata, JWKS,
   audience/scope (`commander:read`, `commander:execute`), refresh, revocation,
   `WWW-Authenticate` denial, cookie/bearer separation (ADR-0015).
3. Remote ingress per ADR-0007: Worker + OAuth + private route (issue #191);
   `commanderd` stays loopback/Tailscale; disabling any single ingress must not
   fail health.
4. Human ChatGPT web journey: OAuth → tool discovery → device/workspace
   inspect → one bounded action → audit/correlation receipt → revoke. Same
   source SHA and target for ChatGPT, CLI and stdio.

Exit: UX-07 transcript/screenshots, exact App ID + resource, on-device
receipt, negative scope/revoke tests, `tests/egress` green.

## 4. P2 — Control Center (`packages/operator-web`, ADR-0020/0021)

Ship read-only truth first; high-risk surfaces last.

1. Navigation/order: Overview → Machines → Workspaces → Sessions/Jobs →
   Tasks → Audit & Evidence → Releases → Access. Computer/Sandboxes remain
   roadmap-labeled until their backend admission exists.
2. Honest state semantics: enrolled/connected/healthy/admitted/converged are
   distinct counts; offline/unknown in the denominator; never infer active
   release from an installed symlink (`docs/FLEET-VISIBILITY.md`).
3. Golden journeys UX-01..UX-06 against a real isolated canary; then scoped
   execute/cancel, guarded file write + revert (expected-hash concurrency).
4. Mobile/tablet layouts and UX-10 incident triage; accessibility checks.
5. Typed receipts/audit views: correlation ID, actor, grant, device,
   SHA/digest, rollback eligibility.

Exit: UX-01..06 and UX-10 pass on a real canary; denial/offline/unknown
never render as healthy.

## 5. P3 — Standalone/external packaging (CHE-243, parallel-safe)

- Externalize org assumptions: repo-owner allowlists and workload-grant
  issuers become injected policy/provider seams; fail-closed default stays.
- License inventory; installer + upgrade/rollback guide; supported OS matrix;
  first-run wizard.
- No external claims until P6 isolation proof.

## 6. P4 — Sandbox provider admission (isolated only)

1. Keep #214 (SPACE) off and `execution_ready:false`/`ttl_enforced:false`
   honest until live admission; #215 (Cua Spaces) advances only after
   independent review, exact-head CI, driver attestation and operator-owned
   callbacks. Do not distribute FSL/AGPL transport code accidentally.
2. Provider E2E on isolated host: finite TTL, idempotent create/cancel,
   independent cleanup reconciliation, output bounds, egress policy, quota,
   spend receipt, restart-interruption behavior.
3. Provider error is a surfaced error — never silent reroute to a real device.

Exit: real disposable target create/run/expire/destroy with cost receipt and
zero fleet reach.

## 7. P5 — Public demo (after P2 + P4)

- Public shell on operator-web API: `/`, `/demo`, `/how-it-works`,
  `/security`, `/docs`; visitor bound to separately provisioned disposable
  sandbox; tiny allowlist, rate limits, abuse budget, destroy receipt.
- External-browser E2E on approved staging origin first; only then
  `chefcommander.tech` purchase decision and .tech fund submission
  (deadline 2026-12-15; verify terms on submission day).
- DNS is a Cloudflare operation, not an external blocker. Verified route on
  2026-10-23: Composio CLI in the personal ("you") context — toolkit
  `cloudflare_api_key`, connection `cloudflare_api_key_dossal-cush` (ACTIVE).
  Read-only proof: `composio execute CLOUDFLARE_API_KEY_LIST_ZONES` returns
  zones `chefgroep.nl` and `chefgroep.online` on account
  `3658edc5d94b8eb1fb06790e4b712877` with `#dns_records:read|edit`.
  Mutation-capable tools present: `LIST_DNS_RECORDS`, `CREATE_DNS_RECORD`,
  `OVERWRITE_DNS_RECORD`, `DELETE_DNS_RECORD`, `GET_ZONE_DETAILS`.

## 8. P6 — Independent external install

- Fresh unrelated org: install → enroll → connect → authorize → execute →
  inspect, while a second org provably cannot read or affect resources.
- Only then evaluate hosted/billing/multi-tenant options.

## 9. Evidence rules (apply to every lane)

- SHA-scoped evidence only; a green head, a release tag, `/healthz`, OAuth
  metadata and a real user journey are distinct milestones — record each
  separately with artifact + SHA + run/log IDs.
- Negative tests required: foreign `device_id`, missing execute grant,
  expired/revoked tokens, non-allowlisted roots/commands, concurrent
  sandbox isolation, ambiguous timeout → `unknown`.
- `applied != verified`; exit code 0 is not proof of external side effects.
- Docs PRs (incl. #216) are plans, not product proof; mocks and browser
  screenshots alone are not acceptance.
- DNS changes are delegated to Cloudflare via the verified Composio
  `cloudflare_api_key` connection in the "you" context. Sequencing still
  applies — public-origin DNS only after the staging E2E proof, not as a
  speculative early step.
- This plan authorizes **no** domain purchase, fleet migration, vendor
  retirement or hosted tenant service; DNS mutations stay tied to their
  proof-gated step in P5.

## 10. Immediate next actions

| #   | Action                                                    | Lane  | Blocking                |
| --- | --------------------------------------------------------- | ----- | ----------------------- |
| 1   | Merge #225 + #219 after exact-head gate                   | P0    | Canary CI trust         |
| 2   | Fresh canary host admission + endpoint inventory per #188 | P0    | Everything fleet-facing |
| 3   | Review/merge #223; verify live App ID + OAuth metadata    | P1    | ChatGPT E2E             |
| 4   | operator-web Overview/Machines read-only slice            | P2    | UX-01..06               |
| 5   | Independent review of #215; keep #214 off                 | P3/P4 | Computer/Sandbox        |
| 6   | Merge #216 (product docs) to anchor UX/delivery gates     | All   | Shared vocabulary       |
