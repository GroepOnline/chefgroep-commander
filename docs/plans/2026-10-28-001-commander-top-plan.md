# Commander "volwaardig top" plan van aanpak — 2026-10-28

Prepared 2026-10-28 against `main@c33e26d375615b395f78e9d92fee0ae84cc5d1c4`
(source `package.json` `0.3.4`, latest published release v0.3.3). Refreshes and
extends `docs/plans/2026-10-23-001-commander-delivery-plan.md`; the P0–P6 spine
and its evidence rules are kept. Umbrella issue: #217. Authoritative boundaries
remain `docs/ARCHITECTURE.md`, `docs/SECURITY.md`, `docs/ROADMAP.md`,
`docs/RELEASE.md`, `docs/MIGRATION.md`, `docs/CANARY.md` and the PRODUCT-* gates
on PR #216.

## 1. Definition of "top"

"Top" = every core lane at evidence label **end-to-end user verified**
(labels: source implemented → test verified → published artifact → installed →
runtime verified → end-to-end user verified). Concretely:

| Lane                    | Top state                                                                                                                                             | Closing evidence                                 |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Release truth           | Every claimed head has a published immutable artifact + attestation; `publication` probe green; installed/running digest readback on enrolled devices | Probe green on main; per-device release readback |
| Vendor retired (M4/P0)  | CHE-199 vendor-off canary + bounded rollback proven; staged fleet migration done; zero `mcp.desktopcommander.app` dependency                          | #188 closed with receipts                        |
| First-party access (P1) | Ordinary ChatGPT web + Claude reach Commander via own Worker+OAuth ingress; ordinary web E2E proven                                                   | #55, #191 closed; UX-07 transcript               |
| Control Center (P2)     | UX-01..06 + UX-10 pass against a real isolated canary; honest offline/unknown states                                                                  | UX run receipts on canary SHA                    |
| Security baseline       | CodeQL critical/high triaged with threat-model evidence; exploitable paths remediated; sandbox contract decided and enforced or explicitly accepted   | #229 closed; rescan counts                       |
| Scale-out (P3–P6)       | Org-neutral packaging (CHE-243), admitted sandbox provider, public demo, external install                                                             | Per-lane exit receipts below                     |

"Top" for the **product spine** is P0–P2 + security baseline; P3–P6 are the
broader productization lanes that run in parallel where capacity allows. They
may not claim production readiness before P0 exits.

## 2. Verified baseline 2026-10-28

| Layer                         | Observed                                                                                                                                                          | Proves / does not                                                                                              |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Source                        | `main` `c33e26d`, `package.json` `0.3.4`                                                                                                                          | Repo state only                                                                                                |
| Releases                      | v0.3.3 latest (2026-10-15); 18 commits since; **v0.3.4 source has no published release**                                                                          | No immutable artifact for current head                                                                         |
| Publication probe             | **FAILING on main**: `probe-release-publication.mjs` reports "missing (6 checks)"                                                                                 | Release/publish gap is active, not historical                                                                  |
| CI on main                    | `merge-gate`, `node-tests`, `native`, `security`, CodeQL all green                                                                                                | Source health is good                                                                                          |
| Open PRs (6)                  | #216 product docs, #215 Cua Spaces, #228/#233/#235 drafts, #237 merge-gate drafts; **#216/#233/#237 red on agent-graph drift only**                               | Queue is mostly mechanical debt, not breakage                                                                  |
| Runtime readback (2026-10-24) | weg54 = immutable 0.3.4 `b74b519`; public `commander-dev.chefgroep.online` = different device `dev_085ed…` (Jan v0.3.3 canary), `release:null`, `remote_routes:0` | **Split-gateway**: public ingress fronts no enrolled first-party device and carries no release identity        |
| Vendor retirement             | #188 open; canary UNVERIFIED; vendor quota previously blocked interrogation                                                                                       | Hard blocker for all fleet claims                                                                              |
| Security baseline             | #229: 25 CodeQL alerts (1 critical spawn sink #4, related #3/#31); draft #235 holds reachability evidence + 3 regression tests                                    | Awaits decision: is `process.exec:sandboxed` trusted for arbitrary host code, or must real OS isolation exist? |
| ChatGPT/Connect               | #223 merged (App IDs + scoped CIMD OAuth); no live ordinary-web E2E yet; #191 Worker ingress unproven                                                             | Packaging ≠ attached user                                                                                      |
| Control Center                | `packages/operator-web` exists; UX-01..06/UX-10 not run on a real canary; UI screenshot showcase gate landed (#234)                                               | Source exists, experience unproven                                                                             |
| Sandboxes                     | #214 merged (opt-in SPACE commands, `execution_ready:false` honest); #215 draft needs independent review + FSL/AGPL care                                          | Mock-level only                                                                                                |

## 3. Approach

### Phase A — Hygiene gate (unblock everything; Devin-executable now)

Goal: green baseline where "top" is measured, no stale queue.

1. Cut/publish release v0.3.4 from a green head per `docs/RELEASE.md` +
   `scripts/check-release-publish-gates.mjs`; the probe goes green only on a
   real immutable artifact — reconcile probe expectations only if the gap is
   definitional.
2. Regenerate agent-graph outputs on the three red branches
   (`node scripts/generate-agent-graph.mjs`, commit outputs); land #237 (draft
   merge-gate skip), #228, #233 after exact-head review.
3. Fix #216 CI (graph drift + quality/node-tests) and merge it — it anchors the
   PRODUCT-* vocabulary and delivery gates this plan cites.
4. Decide the CodeQL #4 contract with the owner (see §5): land #235 evidence
   either way; remediation becomes a tracked lane only on a "not trusted"
   decision.

Exit: `publication` probe green, zero red open PRs, PRODUCT-* gates on main.

### Phase B — P0 release and runtime truth (blocks all fleet-facing claims)

Goal: one enrolled canary runs an exact immutable release with vendor stopped,
proves parity, rolls back with receipts (#188).

1. Fresh canary host admission: UTC timestamp, Tailscale identity, SSH
   hostname/arch, installed release path, source SHA, artifact + native
   digests, unrelated workloads to preserve.
2. Before/after endpoint inventory; prove or disprove any
   `mcp.desktopcommander.app` fallback in canary clients.
3. Vendor stop on canary only (operator GO); parity run — command, file
   inspect, bounded task, session, audit; negative auth/path/capability/egress
   tests; no exposed `commanderd` public port.
4. Bounded tested rollback + post-rollback smoke; record recovery latency.
5. Then staged rings per `docs/MIGRATION.md`; untrusted/offline devices stay
   exceptions.

Exit: SHA+digest receipt, installed/running readbacks, canary traces, executed
rollback receipt bound to one exact head. #188 closes only on this evidence.

### Phase C — P1 first-party remote parity (#55, #191)

1. Consolidate the split gateway: decide which enrolled device fronts
   `commander-dev.chefgroep.online`; it must report real `release` identity and
   `remote_routes > 0` — `/healthz` green alone proves nothing.
2. Verify one OAuth resource end-to-end: RFC 9728 metadata, JWKS,
   audience/scope (`commander:read`, `commander:execute`), refresh, revocation,
   `WWW-Authenticate` denial (ADR-0015).
3. Worker + OAuth + private-route ingress per ADR-0007 (#191); `commanderd`
   stays loopback/Tailscale; disabling one ingress must not fail health.
4. Live-verify merged #223 on the actual ChatGPT App; then the human web
   journey UX-07: OAuth → tool discovery → device/workspace inspect → one
   bounded action → audit/correlation receipt → revoke. Same source SHA/target
   for ChatGPT, CLI and stdio.

Exit: UX-07 transcript/screenshots, exact App ID + resource, on-device receipt,
negative scope/revoke tests, `tests/egress` green.

### Phase D — P2 Control Center (read-only first, high-risk last)

1. Navigation/order: Overview → Machines → Workspaces → Sessions/Jobs → Tasks →
   Audit & Evidence → Releases → Access. Computer/Sandboxes stay
   roadmap-labeled until backend admission exists.
2. Honest state semantics per `docs/FLEET-VISIBILITY.md`:
   enrolled/connected/healthy/admitted/converged are distinct; offline/unknown
   in the denominator; never infer release from an installed symlink.
3. Golden journeys UX-01..UX-06 against a real isolated canary; then scoped
   execute/cancel, guarded file write + revert (expected-hash concurrency).
4. Mobile/tablet layouts + UX-10 incident triage; accessibility checks; typed
   receipts (correlation ID, actor, grant, device, SHA/digest, rollback
   eligibility).
5. UI screenshot showcase evidence per the CI gate (#234).

Exit: UX-01..06 and UX-10 pass on a real canary; denial/offline/unknown never
render as healthy.

### Phase E — Scale-out lanes (parallel-safe, no production claims before P0)

- **P3 packaging (CHE-243):** externalize org assumptions — repo-owner
  allowlists and workload-grant issuers become injected policy/provider seams;
  license inventory; installer + upgrade/rollback guide; OS matrix; first-run
  wizard. No external claims until P6 isolation proof.
- **P4 sandbox admission:** keep #214 off and honest until live admission;
  advance #215 only after independent review, exact-head CI, driver attestation
  and operator-owned callbacks; do not distribute FSL/AGPL transport code.
  Provider E2E on isolated host: finite TTL, idempotent create/cancel,
  independent cleanup reconciliation, output bounds, egress policy, quota,
  spend receipt, restart-interruption behavior. Provider error surfaces — never
  silent reroute to a real device.
- **P5 public demo (after D + P4):** public shell on operator-web API; visitor
  bound to separately provisioned disposable sandbox; external-browser E2E on
  approved staging origin first; only then `chefcommander.tech` purchase and
  .tech fund submission (deadline 2026-12-15).
- **P6 external install:** fresh unrelated org install → enroll → connect →
  authorize → execute → inspect; second org provably cannot read/affect
  resources.

### Security lane (parallel, gate for P0 canary claims)

1. Land #235 reachability evidence + regression tests after review.
2. Owner decision on the spawn/sandbox contract (§5); if "not trusted":
   remediate toward OS-enforced isolation (descriptor-anchored FS ops for the
   `js/file-system-race` group #32–#40, process isolation for #4/#3/#31) in a
   separate reviewed PR with denial tests.
3. Dismiss only with written threat-model evidence; confirm via main CodeQL
   rescan before closing #229.

## 4. Sequencing

```text
A hygiene (probe, PR queue, #216, CodeQL decision)
   │
   ├─► B (P0) ──► staged fleet rings
   │      │
   │      └─► C (P1) ──► D (P2) ──► P5 demo
   │                          │
   └─► E: P3 packaging   P4 sandbox ─┘        P6 external
```

B is the only lane gating fleet-facing truth. C, D, E-parts and the security
lane may advance in parallel on isolated capacity.

## 5. Work split — Devin vs operator

**Devin can execute end-to-end:** all Phase A hygiene; release publish
mechanics; docs/CI/PR; CodeQL triage + remediation; Control Center slices;
ingress implementation and split-gateway consolidation; canary evidence
collection over the tailnet lane once GO is given; test harnesses; negative
test matrices.

**Needs Joep / an operator:**

- GO for canary host selection + vendor stop (P0, one decision).
- The sandbox/spawn contract decision for CodeQL #4 — product-security call:
  is `process.exec:sandboxed` intentionally trusted for arbitrary host code?
- Ordinary ChatGPT web OAuth journey (UX-07) — a human account does the consent
  flow; Devin can capture API-level proof and review the transcript.
- Domain purchase / .tech submission (P5) and any DNS mutation.
- Final "top" acceptance sign-off per lane.

## 6. Evidence and safety rules (apply to every lane)

- SHA-scoped evidence only; a green head, a release tag, `/healthz`, OAuth
  metadata and a real user journey are distinct milestones — record each with
  artifact + SHA + run/log IDs.
- `applied != verified`; exit code 0 is not proof of external side effects.
- Negative tests required: foreign `device_id`, missing execute grant,
  expired/revoked tokens, non-allowlisted roots/commands, concurrent sandbox
  isolation, ambiguous timeout → `unknown`.
- No domain purchase, fleet migration, vendor retirement or hosted tenant
  service is authorized by this plan; each stays tied to its proof-gated step.
- Exact-head latch: `merge-gate` SUCCESS plus substantive review of the same
  PR-head OID.

## 7. Immediate next actions

| #   | Action                                                                        | Lane  | Blocking                 |
| --- | ----------------------------------------------------------------------------- | ----- | ------------------------ |
| 1   | Publish v0.3.4 release; publication probe green                               | A     | Canary artifact          |
| 2   | Regenerate agent-graph on #216/#233/#237; land queue after review             | A     | Shared vocabulary (#216) |
| 3   | Owner decision: sandbox contract for CodeQL #4 → land #235                    | A/sec | Security baseline        |
| 4   | Canary admission + endpoint inventory prep (#188); request operator GO        | B     | Everything fleet-facing  |
| 5   | Consolidate split-gateway: release identity + remote_routes on public ingress | C     | ChatGPT E2E              |
| 6   | operator-web Overview/Machines read-only slice                                | D     | UX-01..06                |
| 7   | Independent review of #215; keep #214 `execution_ready:false` honest          | P4    | Computer/Sandbox         |
