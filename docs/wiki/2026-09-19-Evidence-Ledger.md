# Evidence ledger, contradictions and reproducibility

**Date:** 19 September 2026, Europe/Amsterdam. Source baseline `GroepOnline/chefgroep-commander@221e360ae77a62e6a8cb512041564a171dea8745`. This ledger records exactly which type of evidence supports a statement; its own existence does not convert a claim into operational proof.

## Authority and evidence hierarchy

| Assertion | Source observed | Confidence / limits |
|---|---|---|
| Default branch/source SHA | GitHub repository/branch API; fetched `origin/main` in isolated weg54 worktree | Confirmed at fetch; remote can move thereafter. |
| Full source tree | `git ls-tree -r origin/main`, 933 tracked files; focused source reads, exact-SHA worktree | Direct source inventory; not a deployed-package inventory. |
| Pinned donor | `upstream.lock.json`, `vendor/upstream-desktop-commander/PROVENANCE.txt`; GitHub tag ref and independent shallow upstream clone | Verified upstream SHA and byte comparison; 288 matching vendor files, 13 omissions, provenance added. |
| Exact copied source | `scripts/provenance-forensics.py` and `docs/audit/2026-09-19-provenance-forensics.json` | Reproducible 152-file scoped detector; 4,863 / 22,338 substantive lines, with precision/recall limits disclosed. |
| MIT/third-party notices | `THIRD_PARTY.md`, `LICENSES/DesktopCommanderMCP-MIT.txt`, donor `LICENSE`, `upstream.lock.json` | Notices exist in source; published tarball notice inclusion not independently inspected. |
| Source version and tag state | `package.json`, `git tag`, `docs/RELEASE.md`; actual tag object/peeled source must be distinguished | Root is 0.2.4; tags through v0.2.4. A tag alone is not runtime. |
| Normal Jan installation | Jan read-only manifest keys, `readlink -f current`, `ps -eo pid,args` | v0.2.3 installed and gateway/native processes present on date; health/end-user access separately untested. |
| Normal AWS installation | AWS same read-only manifest and process inspection | v0.2.3 installed/process present; alpha additional v0.2.4 source process separately observed. |
| Legacy vendor still active | Jan/AWS process listing and service listing | Multiple upstream vendor processes running on both; do not claim retirement. |
| Historical v0.2.3 rollback | `docs/audit/2026-09-14-v0.2.3-canary-and-rollback.md` plus dated JSON receipts | Repositories contain machine-readable historical evidence; not rerun today. AWS initial restore failure and subsequent recovery must both remain visible. |
| End-user cutover | Linear CHE-199 and CHE-200 fetched 19 Sep; open GitHub #55, #107 | In Progress/open; no complete vendor-off ChatGPT+local-client or fleet retirement acceptance established. |
| CI functionality | Local focused commands against SHA plus GitHub PR #109 and issue #108 | Main version-sync FAIL, boundary PASS, provenance 5/5 PASS; not a full suite/remote gate result. |
| Security redaction | Current `packages/policy/src/workload.js` vs GitHub PR #110 | Change proposed, not on baseline main; do not assert fix deployed. |
| DeepWiki availability | `deepwiki.read_wiki_structure` on private repository | Tool returned `Repository not found`; no fabricated indexed wiki. Local branch files are the produced artifact. |

## Direct commands and results

Run from clean `docs/deepwiki-forensics-20260919` worktree, never from the original dirty local checkout. No output contains credentials. Commands below do not change production devices.

```bash
# Freeze scope
 git rev-parse HEAD
 git ls-files | wc -l
# Reconstruct exact donor provenance
 git -C /path/to/upstream-v0.2.47 rev-parse HEAD
# Generate and inspect per-file forensic evidence
 python3 scripts/provenance-forensics.py
# Focused checks on the unmodified base
 node scripts/check-version-sync.mjs
 node scripts/check-standalone-boundary.mjs
 node --test tests/provenance/pin.test.mjs
```

Observed `git rev-parse HEAD`: `221e360ae77a62e6a8cb512041564a171dea8745`. Donor tag SHA: `9bd8422dd676d5ab93d977bcdcafb3ec58788bd3`. Upstream tracked files 301, copied byte-identical files 288, missing 13, changed zero; vendor adds one provenance record. Version sync exit 1 with `packages/evidence=0.2.2 root package.json=0.2.4`; standalone exit 0 (144 source files checked); donor provenance tests 5/5 pass. No full npm test, Rust test, GitHub gate, tag publication or deployment in this research.

## Three important inconsistencies

**Wiki freshness:** `wiki/Home.md` says 11 September `main@54c9d9f`; latest checked branch is 17 September `221e360`. The old pages remain a historical snapshot, and the new index is SHA-scoped. Do not silently rewrite source dates or call 11 Sep details current.

**Published versus activated:** `docs/RELEASE.md` documents tags up to v0.2.4 and future v0.2.5; Jan and AWS normal `current` path still show v0.2.3, and a distinct AWS alpha process shows v0.2.4 source. These are compatible when releases and installations are separate stages. Never report 'fleet on v0.2.4' from the release table.

**Green side-by-side versus vendor-off:** 14 Sep receipts show side-by-side validation and an actual rollback but vendor still active. CHE-199 was reopened after automated/draft-completion confusion and remains In Progress at 19 Sep, CHE-200 also In Progress. A `Done` status in an older snapshot or merging a routing PR is not execution proof.

**CI source versus security fixes:** repository version sync failed locally on main and PR #109 proposes the repair; PR #110 proposes workload-id redaction. Neither proposed correction may be counted as part of audited main until merged and checked at an exact new SHA.

## Questions requiring a different kind of evidence

- **Actual release artifact inclusion:** fetch published immutable v0.2.3 and v0.2.4 tarballs/sha256, list contents and verify whether donor `vendor/` or legacy `packages/mcp-compat/src` are shipped. Compare exact running process modules and native binary digest; do not extrapolate from source.
- **Semantic inheritance:** inspect entire Git history and AST/structural similarity for reformatted, renamed or translated implementations, especially `mcp-compat`'s 1,702 unmatched substantive lines and non-compat package behavior. Confirm origin on a per-function basis before labeling 'original'.
- **Real ChatGPT acceptance:** establish actual app install/discovery, OAuth consent and read/write/denial calls from ordinary ChatGPT, while vendor stopped on a safe canary. Only CHE-199/issue #55 acceptance can close it.
- **Fleet-wide health:** collect fresh desired/installed/running source/native/tarball evidence and process vendor presence from each enrolled device, including unreachable nodes as exceptions. Jan and AWS alone do not equal the fleet.
- **Operational isolation:** test negative security scenarios against real configured ingress/OS protections; source capability classes do not alone demonstrate kernel sandbox isolation or multi-tenant boundaries.
- **Current reviewer/CI state:** check PR head SHA and required check runs before merging #107/#109/#110, confirm isolated runner trust and capacity; avoid replaying an older green check from another SHA.

## Cross-document navigation

[Research index](2026-09-19-Research-Index.md) · [Current source/runtime](2026-09-19-Current-State.md) · [Architecture](2026-09-19-Architecture-Atlas.md) · [Code provenance](2026-09-19-Code-Provenance.md) · [Security](2026-09-19-Execution-and-Security.md) · [Operations](2026-09-19-Operations-and-Roadmap.md).

**Live links:** [Commander repository](https://github.com/GroepOnline/chefgroep-commander), [open pull requests](https://github.com/GroepOnline/chefgroep-commander/pulls), [CHE-199](https://linear.app/groeponline/issue/CHE-199/commander-m43-vendor-off-canary-parity-and-rollback-proof), [CHE-200](https://linear.app/groeponline/issue/CHE-200/commander-m44-staged-fleet-rollout-drift-detection-and-retirement-gate), [GitHub issue #55](https://github.com/GroepOnline/chefgroep-commander/issues/55), [CI issue #108](https://github.com/GroepOnline/chefgroep-commander/issues/108).
