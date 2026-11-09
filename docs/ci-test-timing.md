# Node timing evidence

The phase-1 CI workflow records `npm test` JUnit output and generates a
per-file JSON/step summary with `scripts/ci/test-timing-report.mjs`.
The report is advisory, not a merge gate or a shard manifest.

With `COMMANDER_TEST_JUNIT` unset or empty, `npm test` writes
`node-tests-junit.xml` in the checkout (Git-ignored). CI still sets an explicit
runner-temporary path. Use a regular file, not `/dev/null`: Node 24.22.1 flushes
reporter files with `fsync`, which fails on that device after tests finish.
The Node 24.22.2 release notes did not list a matching reporter fix; no runtime
upgrade or installed-code patch is needed for this destination correction.
Custom paths, including spaces, remain quoted; failing tests keep a nonzero exit.

```sh
node scripts/ci/test-timing-report.mjs node-tests-junit.xml \
  --file-budget-seconds 150 --json node-tests-timing.json
```

Numeric validation rejects blank/nonfinite/negative testcase durations,
nonfinite budgets and totals outside the finite rounding range before writing
output. Zero durations remain valid. Equal file times sort by code-unit path
order, independent of runner locale. Missing reports still produce notices:
that permits post-failure CI diagnostics, but does not establish completeness.
Malformed numeric evidence exits 2; exceeding a valid budget only warns.

Before timing-driven shards, collect a successful canonical CI run's original
JUnit and JSON with its exact SHA, runtime, runner and run/attempt identity.
Reconcile the full test-file inventory and reject missing, duplicate, unknown or
stale coverage. This reporter is not a general XML validator or artifact trust
verifier; JSON alone does not prove completeness or provenance. Keep Node runtime
lanes separate and do not infer wall-clock speedup from summed testcase time
(nested tests may overlap). No measured timings are committed here, no weights
are guessed, and no test selection/build-once artifact routing changes.

## Per-file identity needs a runtime that emits it

A JUnit `testcase` only carries the `file` attribute from the Node.js line that
added it (nodejs/node#59432, commit `f0aa073`, landed for 24.x). Older runtimes
emit `classname` and `time` but no `file`, so every testcase collapses into one
row with no path and no time can be attributed to a file.

Measured on PR #505, run `42560237630` (2026-11-09, head `dca2c21`, attempt 1,
runner `commander-ci-oci-h2qr4-runner-bk7cx`): the `node-tests` job pins
**Node 22.23.2**, and its uploaded `node-tests-timing.json` held exactly one row,
`(unknown file)`, covering all 1798 testcases. The same canonical command locally
on **Node 24.22.1** produced 223 rows with absolute file paths. The runner and the
artifact upload are healthy; the runtime is the limiting factor.

Consequences, in order:

1. Never derive per-file weights from a report without file identity. The planner
   now reports "timing rows carry no file identity" for this case instead of a
   generic path error.
2. A usable corpus needs a job running the suite on a runtime whose junit reporter
   emits `file`, with its own recorded runtime, exact SHA and attempt. Do not move
   the canonical `node-tests` job off its pinned version to obtain one: that job
   also proves the supported runtime. A separate timing lane is the honest shape
   and needs its own cost and admission decision.
3. Even a complete, provenance-bound corpus stays advisory. Shard selection must
   still be reviewed and measured on its own before any routing change.

## Offline inventory audit and dry-run plan

`scripts/ci/test-shard-plan.mjs` accepts exactly one reporter JSON and derives
the test-file inventory from the current checkout's canonical `npm test`
operands, including `scripts/ci` and the workspace-contract file. It uses the
directory-glob grammar of `tests/ci/test-glob-coverage.test.mjs`, with a
whole-command allowlist rather than attempting to interpret shell syntax.
Unsupported commands/globs, empty globs, duplicates and unsafe/symlinked
inventory paths fail closed. It reads the current tree, including new files,
not an invented historical inventory.

```sh
node scripts/ci/test-shard-plan.mjs --input node-tests-timing.json \
  --shards 4 --output /tmp/node-shard-plan.json
```

Omit `--output` or use `--output -` for JSON on stdout. This command only
audits and writes an advisory offline/local-only dry-run; it never executes
tests, emits execute-ready shell commands, selects tests or changes routing.
No workflow or canonical test operands are changed.

The audit requires `schema_version: 1` and `by_file` rows with safe relative
`file` paths and numeric finite nonnegative `seconds`. Every current inventory
file must occur exactly once; missing, unknown or duplicate rows fail.
Zero is valid; aggregate overflow is rejected. Shard count must be a positive
safe integer no greater than file count. LPT assigns descending measured
per-file summed testcase seconds, with code-unit path ties and lowest shard
index load ties. All-zero inputs can leave shards empty under that tie rule.
Reporter rounding is retained; no missing measurements are guessed.

Invalid inputs exit 2 before touching an existing output. Input/output aliases
(including symlinks and hard links) are refused. Local output writes are not
a transaction against concurrent filesystem mutations; use a dedicated
output path in a trusted local workspace.

Validation scope is **per-file reconciliation only**. Aggregate reporter fields,
test outcomes, XML validity, run identity, source fingerprints and provenance
are not certified. A same-path source change or forged timing rows can pass;
exact-SHA successful complete CI evidence must still be collected and verified
separately before any future routing proposal. Local observations are not
trusted CI evidence. Nested testcase sums can overlap and are neither
wall-clock estimates, lower bounds nor speedup predictions. No run/SHA or
measured weights are invented or committed by this tool.
