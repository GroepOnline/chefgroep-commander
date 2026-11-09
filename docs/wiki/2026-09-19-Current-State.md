# Current truth: source, releases, deployments and acceptance

**Snapshot:** 2026-09-19; source `221e360ae77a62e6a8cb512041564a171dea8745`. Evidence is only current at its individual observation time.

## Repository baseline

- GitHub default branch: `main`, protected; head commit 17 September 2026, documentation update to vendor replacement plan.
- 933 tracked files at this SHA: 289 donor snapshot files, 177 package files, 172 docs, 147 tests, 31 scripts, 12 crates, 9 wiki files, plus tooling/workflows.
- 182 commits reachable from `main` in fetched history; `package.json` source version is `0.2.4`.
- Tags through `v0.2.4`; `docs/RELEASE.md` calls the next intended source line `v0.2.5` unreleased, but its release table has historical SHAs inconsistent with actual Git tag refs. Treat tags and immutable release manifests as authority, not abbreviated prose.
- Weg54 original checkout `677a56c` was **19 commits behind** `origin/main` and has local `.gitignore` edits and `.kater/`; we fetched without resetting it and used a clean sibling worktree from the current head.

## Actual runtime, read-only host observations on 19 September

| Target | Installed normal Commander | Additional instance | Vendor Desktop Commander | What this proves |
|---|---|---|---|---|
| Jan | `current` resolves to `releases/2a1f05861e34a6b692ada9803fd4d93a0d207406`, manifest v0.2.3, native digest `56e5419a27a66f6f3fd8de3b87a7bdcf79dffdf83d8bc0c3057015ab4d750084`; gateway CLI and `commanderd supervise-json` present | No second gateway established in this read | Multiple upstream `@wonderwhy-er/desktop-commander` remote/node processes present | v0.2.3 installed, process present, vendor still active. Not vendor-off proof. |
| chef-platform-aws-01 | Same v0.2.3 `current` SHA and native digest; CLI and native process present | Isolated alpha CLI at `/opt/chefgroep-commander-alpha/releases/ac2d6247735c55a68ba5a8f03f2e0337f947a82e/` | Upstream service/processes present | Two first-party installations have separate provenance; the alpha does not upgrade normal fleet. |
| weg54 | Git worktree and donor/forensic study available | Not inventoried as production activation | RDC device online during research | Research host only; not a permanent CI runner. |
| joep | Not probed | None inferred | RDC records offline | Explicitly unverified; no host actions attempted. |

Readback methods: `readlink -f .../current`, whitelisted manifest keys and `ps -eo pid,args`. A current symlink and process list do not themselves prove network reachability, health, complete runtime parity, source attestation of the running binary, or ChatGPT attachment. Both installed normal manifests report `schema_version=2` and native SHA shown above. No secrets copied.

## Verified historical deployment evidence, not current conclusion

- `docs/audit/2026-09-14-v0.2.3-canary-and-rollback.md` and neighboring JSON receipts: immutable v0.2.3 published; actual rollback to v0.2.2 and restoration tested on Jan/AWS; authenticated two-host checks; final `promotion_blocked` because vendor remained running. The AWS initial restore attempt failed then recovered; preserve that failure in the history.
- `docs/audit/2026-09-15-authenticated-alpha/`: isolated authenticated alpha evidence; it is not the complete ordinary-ChatGPT acceptance or fleet retirement.
- No fresh vendor-off, real ChatGPT plus local-client acceptance, complete migration-ring evidence or vendor-retirement proof was found in the selected current authority. Linear CHE-199 and CHE-200 are **In Progress** as fetched 19 September.

## Current pull requests and open issues (checked 19 September)

- PR #107: CHE-199 vendor-off operational plan, not completed execution.
- PR #109: fixes repository-wide `packages/evidence` version drift and a git-filter scope CI failure; open and **not** part of this main snapshot.
- PR #110: workload ID redaction fix; open and **not** part of main.
- Issue #108: isolated CI capacity and code failures; runner registration and actual job pickup not proven. Weg54 is explicitly not intended as a permanent runner.
- Issue #55: real ordinary ChatGPT web App/plugin acceptance still open. Source app metadata/local canary do not establish an available, user-selectable ChatGPT app.
- Issue #89: CodeFactor maintainability findings; status of individual warnings must be verified against new SHA before closing.

## Local verification of this exact main, on weg54

- `node scripts/check-version-sync.mjs` **failed**: `packages/evidence=0.2.2`, root `package.json=0.2.4`.
- `node scripts/check-standalone-boundary.mjs` **passed**, checked 144 source files, organization-neutral result.
- `node --test tests/provenance/pin.test.mjs` **passed 5/5**.
- These focused results do NOT imply `npm test`, Rust tests, CodeQL, publication, or deployed acceptance passed. PR #109 describes other CI blockers and capacity issues; the complete suite was not rerun in this research.

## Important contradiction resolution

`docs/RELEASE.md` and `docs/VENDOR-REPLACEMENT-AND-ROLLOUT.md` describe different perspectives and some dated statements. Current source truth is from SHA; current issue acceptance from fetched Linear/GitHub status; actual process truth from host readback. None may silently promote another to 'done'. The donor must remain available for rollback until CHE-199 acceptance and CHE-200 retirement evidence are complete.
