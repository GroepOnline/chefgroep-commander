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
