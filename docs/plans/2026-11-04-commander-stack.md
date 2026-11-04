# Commander branch consolidation, 2026-11-04

## Scope

This cumulative draft PR starts at `452a738dd208c8d5c542f56c5b538849f3e522b1`.
The input inventory contained eight open PRs and 30 non-main branches.
Original branches and PRs remain unchanged. Uncommitted reference-checkout work is outside this inventory and remains untouched.

The stack includes intended source changes, not every historical tree. Squash-merged work stays on current main rather than restoring older implementations.

## Open PR inputs

| PR   | Source head                                | Decision                                                                                                                                          |
| ---- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| #293 | `f372d6a5715dfbb35977f9c550f17a588929383f` | Merge resolved head, including valid Rust-cache action pin.                                                                                       |
| #296 | `926aec210e8db9112070e365426461d1ea185012` | Merge CodeQL local SARIF and explicit upload opt-in. Correct outdated runtime-probe documentation.                                                |
| #301 | `445fb385d3dbde5acb43fa6ddd48e03d76e44df3` | Retain `.opencode/showcase/` artwork. Exclude unrelated `claude-code` dependency and `bun.lock`.                                                  |
| #302 | `83ec9cf47ab95f7d42ac4cca7da1d4f670f5e7fe` | Exclude absolute `/home/jan/` node_modules symlink. No product change.                                                                            |
| #303 | `fa8b3e1ccb36a2696e31899fb122eba557720342` | Recover optional Sites bridge with separate caller authentication and bounded streaming body reads. No deployment or platform-availability claim. |
| #304 | `51700f3f36cf061bde13ffab07d42f18bc516032` | Exclude truncated test file, which deletes 221 lines and ends inside a try block.                                                                 |
| #305 | `0870f9eb66cc4bfa8f2a031f1318e66adc00df50` | Label validation already landed in #179; test matches main. Exclude stale generated graph and absolute node_modules symlink.                      |
| #306 | `535156adf9ce0ca585101919f3d7dded89077715` | Exclude 637 target/ build-output files. No source change.                                                                                         |

## Other live branch inputs

| Branch                                           | Source head                                | Decision                                                                                                                                                                                                     |
| ------------------------------------------------ | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| chore/pendo-mcp-analytics-preflight-20261025     | `eea79ff31f442ed5705fd2940b7a2c10edc31673` | Already covered by #233 and newer bearer nonreflection tests.                                                                                                                                                |
| ci/failure-ledger-20261029                       | `859fe7319ef64957cda65c00a48a1eda70db0eab` | Already covered by #240 and newer backfill/readback checks.                                                                                                                                                  |
| ci/prepush-contract-20261029                     | `6be9ba2af09bde209f6a364a9e64dbc2cf40c5f5` | Already covered by #239; preserve newer fail-closed test selection.                                                                                                                                          |
| ci-failure-ledger                                | `980e291b09fd709a70dba47e45c7b1906649f943` | Keep separate operational data branch, not product source.                                                                                                                                                   |
| devin/1793227423-commander-top-plan              | `ccc1e6e471a46f2f54ac123f8465eb8e2456f173` | #238 landed; all three nongenerated changed files match main.                                                                                                                                                |
| docs/ce-solutions-graph-merge-workflow-creds     | `a2f252f7a24ad7c782fbc6ebd2c7700a879c73f7` | Exact patch-equivalent of landed #230; duplicate #263 closed.                                                                                                                                                |
| docs/public-product-demo-grant-2026              | `73f83d6754643066c248fe7f7ac95deecda3b5e4` | #216 landed; preserve later documentation.                                                                                                                                                                   |
| feat/complete-commander-release-bundles-20261020 | `3df779f603c73549db72d76182cd4449b8e88bb2` | Recover standalone companion packager with input/archive and receipt validation. No automatic publication.                                                                                                   |
| feat/gateway-machine-discovery-20261030          | `1c9d42f60c250c7a7c02cf9e7f9028de7b8121aa` | Nongenerated changes match #244 and have subsequent fixes.                                                                                                                                                   |
| fix/oauth-es256-jwks-20261029                    | `63d5a2614f91be83184669d1fb8ecee0e3c6e434` | #242 landed; all four changed files match main.                                                                                                                                                              |
| fix/release-publisher-current-host-20261002      | `9b236466e029e7ca3bae5bc8b642c422d86b2203` | #169 landed; do not restore obsolete publisher identity/toolchain.                                                                                                                                           |
| pr-215-fresh                                     | `21cc3ebcb35af7532cbbc4d0c72944c50d628dad` | #268 closed; #215 and #275 cover work with better ambiguity handling.                                                                                                                                        |
| pr-216-fresh                                     | `cd7c8d188000b868c022e239aed980d2f1a2a0c7` | #269 closed; #216 and #275 cover work.                                                                                                                                                                       |
| pr-223-fresh                                     | `17a87edca5a3baa37bd2e82c76b74cc3b5a5a201` | #272 closed; #223 and #275 cover work. Do not restore invalid CIMD schema placement.                                                                                                                         |
| pr-225-rebase                                    | `ec2110947e3b2ceb4a8478fce664ed10b5e38b09` | #270 closed as duplicate; #275 adds exact-SHA dispatch fixes.                                                                                                                                                |
| pr-233-rebase                                    | `edd4202c8063fb82b3ec9db3b89c84824afd7e52` | #271 closed; #233 and #275 cover work.                                                                                                                                                                       |
| release/0.3.1                                    | `066e2f649513a5663161b2d31d0905619a099bdd` | #203 historical release; keep source version 0.3.6 and newer Cargo.lock guard.                                                                                                                               |
| rescue/pr143-arc-oci-20260929-20261104           | `3a623d658e5c63ca2d5070c7bb39217ff34d347f` | #299 explicitly superseded. llvm-objdump solution exists; retain newer publication trust checks.                                                                                                             |
| rescue/pr240-review-fixes-20261104               | `04ebcff2655258030af96ce4d312a3671cda0875` | Older ledger logic superseded. See queue admission limitation below.                                                                                                                                         |
| research/commander-autoresearch-buffer-20260927  | `f2eb5bd37460fc030cc80def5096d4031437a0f9` | #300 explicitly superseded. Preserve finite-result validation and post-stat growth rejection.                                                                                                                |
| research/target-label-prototype-guard-20261001   | `3c650f433c8d6d91837705d7fcf4682d88c62267` | #166 replaced by #179. Preserve newer principal binding.                                                                                                                                                     |
| security/agent-findings-20261028                 | `379702783b8adb652f15029424745ec25b9f91a4` | Recover root-identity selection hardening only. Native search/process fixes landed via #286. Do not restore weaker acknowledgement-based sandboxing. Unwired assertCanonicalAllowed helper remains excluded. |

## Validation and admission limitations

- `scripts/verify_gate.sh` does not exist here. Repository validation is the Husky commit/push checks and the declared CI workflow. Absence of that script is not a passed gate.
- Local full Node baseline was stopped during artifact-install tests to limit disk consumption. It is a partial run, not acceptance evidence.
- Native tests and Sites Next build require CI or another approved build lane. No native build, service change, deployment, release publication, or vendor retirement occurred.
- `queue: max` is documented by GitHub, but pinned actionlint 1.7.11 rejects the key. An isolated regression confirmed the current test matches a comment rather than configuration. The experiment was not admitted to this stack; current ledger behavior and tests are unchanged. Adopt queueing only with a compatible pinned workflow validator and a structural regression test. Hourly backfill remains in place.
- The initial x86-64 gitleaks binary crashed under emulation on this ARM64 host. Matching ARM64 gitleaks 8.24.2 and actionlint 1.7.11 binaries were verified against release checksums and run locally. The CI security gate remains required.
- Branch-protection and ruleset reads returned HTTP 403. Required-review policy is not verified.

Inventory method: live branch and PR APIs, exact-head snapshots, merge-base, patch-id comparisons, and source-file comparison against main. No original PR was closed or rebased.

## Arena cleanup

Two independent source reviewers and a cross-judge examined the three recovered
components. Both proposals scored 8/8; proposal A won the tie because it identified
a reachable FIFO-open hang. Two child-process regressions reproduced archive and
sidecar FIFO hangs before the fix. Nonblocking descriptor opens let the existing
regular-file guard reject both without replacing descriptor checks with pathname checks.

The existing npm globs now include standalone script tests. Their pre-push mapping
widens to the full suite, including test-only changes. Sites library discovery is
part of canonical lint regeneration, with a regression that failed before the change.
No new verifier, dependency, publisher workflow, or authorization mechanism was added
by the cleanup. Unnecessary test relocation and cosmetic production rewrites were
rejected; security checks remain intact.
