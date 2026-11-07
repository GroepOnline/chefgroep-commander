# Commander PR-stack review — 7 November 2026

This review consolidates the 17 inventoried open PRs into the existing **#320** integration branch. The auth chain remains in dependency order: **475 → 477 → 478 → 480 → 481**. Original commits are retained, with one independently verified duplicate: #444 is covered by #463 and the subsequent label-permission correction.

The [machine-readable review register](../audit/commander-stack-review-2026-11-07.json) contains a disposition for **99 unique review threads**: all **57 open** threads and **42 previously resolved** threads from the inventory. These are review-coverage counts, not claims that GitHub thread state, required CI, or live acceptance was already complete when this document was committed. Exact publication, pre-push and remote-CI receipts belong to the #320 PR body.

## Source preservation

| Source PR                                                           | Inventoried source head                    | Decision                          |
| ------------------------------------------------------------------- | ------------------------------------------ | --------------------------------- |
| [#320](https://github.com/GroepOnline/chefgroep-commander/pull/320) | `2b6513e4a5522f1ec747ab70cd5ba357ca149f91` | Existing integration base         |
| [#359](https://github.com/GroepOnline/chefgroep-commander/pull/359) | `4c8f970a9f2875a15448dc886fc10fa4c94c352c` | Original commit retained in stack |
| [#444](https://github.com/GroepOnline/chefgroep-commander/pull/444) | `f938a44be02a8ebd4da189ec24a7893a594129b7` | Semantic duplicate of #463        |
| [#461](https://github.com/GroepOnline/chefgroep-commander/pull/461) | `cd8bfd0bdcafc4e6e6f83a1c76bd92064f59444b` | Original commit retained in stack |
| [#462](https://github.com/GroepOnline/chefgroep-commander/pull/462) | `46da12baee60b2607f573c9da3488f7a9e84b8df` | Original commit retained in stack |
| [#463](https://github.com/GroepOnline/chefgroep-commander/pull/463) | `d26140f60c1e574d9bb8b784404abc21c62794d5` | Original commit retained in stack |
| [#472](https://github.com/GroepOnline/chefgroep-commander/pull/472) | `a0e8a8c81ae97eb236051b27a8584b1b5fee4bb4` | Original commit retained in stack |
| [#473](https://github.com/GroepOnline/chefgroep-commander/pull/473) | `5da1a6c2dd19d4ed2c4f004f2baf46b4a52e2bd0` | Original commit retained in stack |
| [#474](https://github.com/GroepOnline/chefgroep-commander/pull/474) | `b2ace08e1b373c60899844e328dc4f8153c7ef04` | Original commit retained in stack |
| [#475](https://github.com/GroepOnline/chefgroep-commander/pull/475) | `b4be42c07acc29255045a676afd61bab8a1dddd7` | Original commit retained in stack |
| [#476](https://github.com/GroepOnline/chefgroep-commander/pull/476) | `45ec54c7e7e719c767268407bc1e04029b5005a4` | Original commit retained in stack |
| [#477](https://github.com/GroepOnline/chefgroep-commander/pull/477) | `fc03cbb40870cc45954e34ea80490d3d255a9496` | Original commit retained in stack |
| [#478](https://github.com/GroepOnline/chefgroep-commander/pull/478) | `ff637957c74c7ee9aca6bfc9d5e0a6cd42a61d19` | Original commit retained in stack |
| [#479](https://github.com/GroepOnline/chefgroep-commander/pull/479) | `0e8488139cdc483ba4b0d7e6bc45355bb824db3b` | Original commit retained in stack |
| [#480](https://github.com/GroepOnline/chefgroep-commander/pull/480) | `7f0e1fb7fa142377620c25c44aa460b0f772bc19` | Original commit retained in stack |
| [#481](https://github.com/GroepOnline/chefgroep-commander/pull/481) | `5c5c7d4daa77e708bdfa5f5752932b0587dc6396` | Original commit retained in stack |
| [#482](https://github.com/GroepOnline/chefgroep-commander/pull/482) | `60aa4ce04cd198a76e6058a1276dc3fdecd1efef` | Original commit retained in stack |

#444 was compared across all 19 changed files. Of 15 nongenerated files, 14 are identical after formatting with the repository's actual Prettier API. The remaining difference is the CodeFactor assertion; the consolidated version parses YAML instead of relying on quoting-sensitive text matching. No unique behavior from #444 is discarded.

## Corrections and independent review

- **Egress isolation:** normalize the actual Node Socket argument shape, guard a previously captured `net.connect` reference, reject custom DNS lookup, and follow Node's enumerable URL/HTTPS option semantics. Nine regressions cover the changed boundaries. The CI comment now distinguishes a manual dispatch from PR admission.
- **Shell capabilities:** detect the additional uutils `env` option-boundary bypass in both supervisors. The slice has 105 passing jobs tests and 15 passing shell-policy tests, including benign data arguments.
- **Auth and browser:** enforce the absolute session deadline after asynchronous token validation/rotation, prevent an old logout from clearing a replacement login, and preserve visible controls and focus after fragment navigation/reload. The reviewed auth tip passed 112 gateway tests and six real Chromium checks at desktop and mobile widths. These use local issuer fixtures.
- **Sail:** match the actual SDK 0.17.2 App, identity, status and expiry contract; bound retries, command lifetime and combined output; verify ownership before cleanup; handle late starts, cancellation, UTF-8 boundaries and close failures. Fifteen targeted tests were independently checked. Named generator fixtures replace the anonymous definitions.
- **Stack replay:** pin inputs, isolate owned worktrees, preserve skipped content on clean and conflicting changes, handle empty commits, execute real commit hooks, settle every parallel replay before cleanup, and atomically compare-and-swap refs with symbolic-ref protection under Git locks. Twenty regressions pass.
- **Graph:** return correct method/Allow responses, enforce streamed UTF-8 byte limits before accumulating or parsing an oversized request, reject malformed structures safely, and define a reproducible hashchain preimage. The gateway retains OAuth, SPACE, origin, session and device-handoff checks. `/graph` exposes static catalog metadata.
- **Benchmark and hooks:** require complete paired measurements, drain output, observe child closure, reject partial reports, write atomically, and bind receipts to native source and binary hashes. Normal Husky checks inspect Git's actual commit index, including temporary indices. The unrelated repeated Cursor stop-fanout and fragile shell-command parsers are removed.
- **Native recovery:** reconcile tasks against current job state; retain an explicit cleanup marker across repeated restarts; refuse new native work while cleanup is unverified; keep runtime inspection available. Persisted process-group IDs are never signal authority. Live cleanup proves the owned, unreaped child and current group before signaling. Failed cancellation does not become successful task cancellation.
- **Node/native bridge:** hard timeouts do not signal a process-group ID read from the ledger or accept a late success. Ordinary ledger writers preserve newly persisted native records and sticky cleanup markers; malformed marker values or newly corrupted ledgers fail closed. A controller closing stdin no longer crashes the caller with an unhandled EPIPE or disables its watchdog. The final slice, `40098cfd506c97fcb0b000f5cdf46bb6f4e7eaba`, passed 20 focused tests with zero skips on Node 22.23.2; independent real-child reproductions confirmed both transport failure and cleanup-pending behavior.

The native source was independently reviewed. Its fleet gates passed 57 Rust tests, 77 targeted Node tests, formatting and Clippy with warnings denied. The reconcile model checked six invariants over 9,216 generated / 6,912 distinct states; three deliberately broken models failed on their expected invariant. Six exact Rust selections, including real binary startup, provide separate executable checks bound to the same source fingerprint. Model scope and limitations remain explicit in the repo skill.

## Content-bound validation

The measured release binary is SHA256 `a7e76db5d2676873ea576ba7968794c3849ee68d1d48b136b0a58042e896314a` (3,469,880 bytes). Its native benchmark-source fingerprint is `057c2eea19b66edb77545d6ad8eedb3dc6dcdd5585e0941c56ccc92d529438b2`; the reconcile-source fingerprint is `cb15026e4d6056a8e66e7454e138be0ddf13ad9c32370cb84c432ae4c9100c28`. The root integration checkout independently matched the source fingerprint and binary hash before enabling real native integration tests.

The new benchmark has five complete pairs and no errors. It records host load, exact Node executable and Rust compiler. Native `run-json` also persists a ledger, so the comparison is not an equivalent-feature workload or a claim of optimization gains.

The Sites application built successfully on Node 22.23.2, including its worker configuration. Fresh npm audits for root, Cloudflare worker and Sites each returned zero advisories. The donor development lockfile omission is intentional and documented in the current import/provenance contract; donor source, MIT notice and upstream pin are preserved.

The build host injects Datadog instrumentation and has an unrelated ancestor Node shim. A task-local launcher removes only Datadog require/import options and pins the official supported Node executable; the ignored local shim is pinned consistently for npm subprocesses. This is an environment workaround, not a product change or a skipped gate. Normal Husky pre-commit and pre-push hooks remain active. Browser checks run separately because the existing pre-push isolation intentionally clears `COMMANDER_*` environment variables.

## CI and rollout boundaries

The main ruleset requires **merge-gate** and **node-compat**, strict status checks and squash integration. Protection remains active. At the pre-publication check, Commander was absent from the organization's selected Actions repositories. A previous explicit Actions billing-lock failure is separate from artifact retention. The PR body records the result of the scoped admission action and the fresh required-CI attempt; local tests or third-party review checks do not replace those gates.

Commander artifact retention is seven days. The central documentation correction is on existing [ci-runners PR #44](https://github.com/GroepOnline/ci-runners/pull/44), commit `c5f87252153ef0b6864f2ecc84bc52c876d1f82e`; that PR's merge remains separately gated. The hosted-capacity probe was reviewed as source and is not proof of runner capacity.

Public Auth rollout still requires deployed ingress/admission policy and a real Auth/canary receipt. A 512-entry pending-login cap with a 600-second TTL bounds memory and lifetime; it does not itself prove availability under abuse. Live Sail creation/network/expiry/termination acceptance is also separate from the exact-SDK fixture tests.

**Temporary native recovery limitation:** after a real crash, unverified historical processes require independent operator identification and cleanup, followed by an explicit offline ledger correction with a backup. The implementation blocks new native work while that condition remains; it does not pretend that an unverified process was killed or reattached. Normal multi-process transactions on a deliberately shared custom ledger are not claimed by the Node adapter's sequential-update preservation fix.
