# Operations, release gates and roadmap with actual acceptance states

**Observed 19 September 2026**, source `main@221e360ae77a62e6a8cb512041564a171dea8745`. Date and authority are attached to every section. This is a decision/evidence log, not a mandate to make production changes.

## Where Commander stands

The repository has substantive source foundations and multiple published tags through `v0.2.4`. On Jan and AWS, the normal `current` install still resolves to the same `v0.2.3` artifact source commit `2a1f05861e34a6b692ada9803fd4d93a0d207406`; gateway/native processes are present. Both also have vendor Desktop Commander processes running. AWS has a *separate* alpha gateway under `/opt/chefgroep-commander-alpha/releases/ac2d6247735c55a68ba5a8f03f2e0337f947a82e/`. The GitHub default `main` now has source version `0.2.4` with further commits after the tagged v0.2.4 source; no fleet-wide v0.2.4 activation is proven. A separate alpha process is not a migration of the normal fleet.

## Acceptance state by subsystem

| Area | What exists in source/historical evidence | What is not established now |
|---|---|---|
| Gateway and MCP transports | First-party HTTP gateway, separate stdio forwarding launcher, optional ingress, request identity | Real selectable ChatGPT web app end-to-end. Issue #55 remains open. |
| Native execution | Rust `commanderd` and native run/task/search/snapshot seams; bounded Node fallback | Full current fleet native parity, durable live jobs across owner death or all wait modes in native `run-json` |
| Security | Auth checks, screenshot hop auth, policy and egress tests, private bind | Deployed signed device identity throughout fleet; real vendor-off negative checks; PR #110 security fix merged |
| Release integrity | Immutable v0.2.3 published source/native/tarball provenance; actual Jan/AWS rollback to v0.2.2 and restore receipts dated 14 Sep | A published release being deployed everywhere; v0.2.4 standard fleet activation |
| Fleet | Read-only collector, digests/inventory schema, planned rings | Vendor retirement, all device convergence, offline exceptions reconciled |
| ChatGPT alpha | Source app metadata, alpha ingress/operator contract and historical isolated runtime | Real ChatGPT attachment and end-user read/write acceptance |
| Target fabric | Daytona/provider/placement/leases source code and tests | Fleet-wide M5 product acceptance, all provider conformance, an external multi-tenant rollout |
| CI | Version-sync and standalone/provenance checks exist | Current main version-sync green; fresh complete exact-head jobs on isolated runner |

## Release/rollout is a chain, not one Boolean

1. **Source**: GitHub `main` exact commit and known changed files.
2. **CI**: required checks on this exact commit, not a prior branch's green result.
3. **Artifact**: immutable tag, signed/provenance manifest, checksum of published bytes, native digest and rollback target.
4. **Installation**: correct bytes staged and installed on the named device; distinguish symlink and available release directories.
5. **Activation**: running gateway/native release identity matches the installed manifest and native digest at startup; availability/health separately verified.
6. **Acceptance**: real client invokes real tools, failure negatives/restart and rollback proven *with vendor off*.
7. **Rollout**: CHE-200 rings, exceptions/offline devices, independent on-host evidence and final vendor-retirement report.

`docs/RELEASE.md`, `docs/MIGRATION.md`, `docs/CANARY.md`, `docs/FLEET-VISIBILITY.md` define these separate source/artifact/runtime gates. Historical v0.2.3 receipts show actual rollback and a first restore failure on AWS followed by successful recovery; preserve both. Final 14 Sep inventory says `promotion_blocked` due to `vendor_desktop_commander_still_running`, `converged=false`.

## Work genuinely outstanding (live tracker checked 19 September)

**CHE-199** ([Linear](https://linear.app/groeponline/issue/CHE-199/commander-m43-vendor-off-canary-parity-and-rollback-proof), In Progress): stop vendor safely on a **qualified noncritical canary** only after identifying live workloads and rollback owner. Prove actual ChatGPT *and* local-client contract, complete parity matrix, restart/reconnect, zero vendor callbacks, bounded failures and machine-readable acceptance; preserve process trees that are actively running real work. Source side-by-side tests cannot close this gate. PR [#107](https://github.com/GroepOnline/chefgroep-commander/pull/107) is a proposed procedure, not evidence it was performed.

**CHE-200** ([Linear](https://linear.app/groeponline/issue/CHE-200/commander-m44-staged-fleet-rollout-drift-detection-and-retirement-gate), In Progress): promote only after CHE-199. Device roster and assignment ledgers need per-device desired/installed/running SHA+digest, health and uptime, adapter auth state, confirmed rollback, explicit offline/drift exceptions, and successive rings. `docs/FLEET-VISIBILITY.md` describes more UI than currently implemented; don't claim a fleet console from an inventory script.

**App acceptance** ([GitHub #55](https://github.com/GroepOnline/chefgroep-commander/issues/55), open): user selects Commander in ordinary ChatGPT, initializes/discovers tools, performs bounded workspace action and authorized mutation where supported, and independently proves rejection. A local app canary or packaged metadata does not meet that requirement.

**CI blockers** ([GitHub #108](https://github.com/GroepOnline/chefgroep-commander/issues/108), open; [PR #109](https://github.com/GroepOnline/chefgroep-commander/pull/109), open): repository main's evidence-package manifest is `0.2.2` vs root `0.2.4` (directly reproduced). Git-filter inspection has a runner/system-scope issue and the scheduled isolated PR workers lack authorized online matching capacity. Never add PR trust labels to the normal AWS company-runtime runner, revive weg54 as permanent runner, or bypass file guard to turn checks green. PR #109 is proposed, not merged.

**Redaction security** ([PR #110](https://github.com/GroepOnline/chefgroep-commander/pull/110), open): workload identifiers require redaction before quota ledger persistence. Status of review and tests must be checked at its exact head; do not mark main secure based on this PR's author summary.

**Maintenance** ([issue #89](https://github.com/GroepOnline/chefgroep-commander/issues/89)): verify individual CodeFactor flags against the new source, closing only when fixed with a commit-backed check.

## Scope boundary and sequencing

- M4 operational acceptance precedes blanket vendor stop or full fleet migration; do not use a documentation PR to stop services.
- M5 provider/placement/evidence source work has landed, but broad production productization and externalization of hard-coded organization policy remain separate, with work described in `docs/ROADMAP.md` and `docs/adr/ADR-0010-standalone-core-extension-boundary.md`.
- For reusable non-Chefgroep core, keep Auth issuer, app name, ingress, device registry, allowlists, grants and optional ChefFactory/Brain/ChefShare/Status integrations configurable. The core is not inherently a model router, fleet runner or CI product.
- Historical plan `docs/VENDOR-REPLACEMENT-AND-ROLLOUT.md` quotes a 4-6-week order, **not** a verified completion date. No duration estimate for these gates follows from source files alone.
- Avoid cleanup/retirement until a complete preservation inventory proves no protected vendor-owned jobs will be lost. A rollback plan is a prerequisite, not a substitute for executing the contract.

## Audit policy for future updates

Update this wiki from exact `main` SHA, open issue/PR status and per-host evidence receipts, each with observation timestamps. Treat an upstream/written plan as hypothesis, source as implementation evidence, released tarball as artifact evidence, and actual client/test as operational evidence. Older snapshot pages remain history and must not silently overwrite current status. See [Evidence ledger](2026-09-19-Evidence-Ledger.md).
