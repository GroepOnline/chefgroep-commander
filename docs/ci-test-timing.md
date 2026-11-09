# Node timing evidence

The phase-1 CI workflow records `npm test` JUnit output and native
`test:summary` events, then generates a per-file JSON/step summary with
`scripts/ci/test-timing-report.mjs`.
The report is advisory, not a merge gate or a shard manifest.

With `COMMANDER_TEST_JUNIT` unset or empty, `npm test` writes
`node-tests-junit.xml` and `node-tests-junit.xml.events.jsonl` in the checkout
(Git-ignored). The event destination is the quoted JUnit path plus
`.events.jsonl`; custom paths therefore keep both reports together.
CI still sets an explicit runner-temporary path. Use regular files, not
`/dev/null`: Node 24.22.1 flushes
reporter files with `fsync`, which fails on that device after tests finish.
The Node 24.22.2 release notes did not list a matching reporter fix; no runtime
upgrade or installed-code patch is needed for this destination correction.
Custom paths, including spaces, remain quoted; failing tests keep a nonzero exit.

```sh
node scripts/ci/test-timing-report.mjs node-tests-junit.xml \
  --events node-tests-junit.xml.events.jsonl \
  --file-budget-seconds 150 --json node-tests-timing.json
```

Without `--events`, the existing JUnit parser and schema-1 JSON API are
unchanged. Numeric validation rejects blank/nonfinite/negative testcase durations,
nonfinite budgets and totals outside the finite rounding range before writing
output. Zero durations remain valid. Equal file times sort by code-unit path
order, independent of runner locale. Missing reports still produce notices:
that permits post-failure CI diagnostics, but does not establish completeness.
Malformed numeric evidence exits 2; exceeding a valid budget only warns.

Before timing-driven shards, collect a successful canonical CI run's original
JUnit, original event stream and JSON with its exact SHA, runtime, runner and
run/attempt identity.
Reconcile the full test-file inventory and reject missing, duplicate, unknown or
stale coverage. This reporter is not a general XML validator or artifact trust
verifier; JSON alone does not prove completeness or provenance. Keep Node runtime
lanes separate and do not infer wall-clock speedup from summed testcase time
(nested tests may overlap). No measured timings are committed here, no weights
are guessed, and no test selection/build-once artifact routing changes.

## Node22 file identity comes from native summaries

A JUnit `testcase` only carries the `file` attribute from the Node.js line that
added it (nodejs/node#59432, commit `f0aa073`, landed for 24.x). Older runtimes
emit `classname` and `time` but no `file`, so every testcase collapses into one
row with no path and no time can be attributed to a file.

Measured on PR #505, run `42560237630` (2026-11-09, head `dca2c21`, attempt 1,
runner `commander-ci-oci-h2qr4-runner-bk7cx`): the `node-tests` job pins
**Node 22.23.2**, and its uploaded `node-tests-timing.json` held exactly one row,
`(unknown file)`, covering all 1798 testcases. The same canonical command locally
on **Node 24.22.1** produced 223 rows with absolute file paths. The runner and the
artifact upload are healthy; that runtime's JUnit format is the limitation.

Node22 already exposes the necessary identity through its documented
[`test:summary` event](https://github.com/nodejs/node/blob/v22.23.2/doc/api/test.md#event-testsummary).
With the existing default process isolation, Node emits a summary for each
entryfile and one final cumulative summary. Its `file` belongs to the entryfile,
even when imported helpers register tests. Test result events instead carry
definition locations and can point to helpers.

`scripts/ci/test-timing-events.mjs` is an additional reporter alongside the
unchanged `spec` and native `junit` reporters. It observes the same execution,
not another test run. The command operands, process isolation, runtime pins,
convergence chain and workflow routing stay unchanged. Reporter/stream/destination
errors propagate normally; the collector never changes exit codes or swallows
errors. The postprocessing step remains advisory.

The JSONL stream has a schema-1 header (`metric`, `node_version`, checkout `root`),
projected summary records (`file`, `success`, `counts`, `duration_ms`), and a
`complete` marker emitted only after normal stream exhaustion. It contains no
test titles, stdout/stderr or error objects. The marker does not imply success.

`--events` requires this complete stream and never falls back to JUnit. Before
writing output it requires one successful cumulative summary, successful file
summaries, valid finite nonnegative durations and safe integer counts, matching
aggregate counts, and exactly one summary for every current canonical inventory
file. Missing, duplicate, unknown or unsafe paths fail closed. Absolute paths are
normalized relative to the recorded checkout root, so a CI checkout can be
audited from another local path. Inventory paths themselves cannot be symlinks.
Syntax errors, early exits, crashes, late async failures or disabled isolation
can leave missing/unsuccessful summaries; none are assigned guessed weights.
Truncated or malformed input exits 2 before touching summary/JSON output.

The resulting **schema-2** JSON explicitly uses
`metric: "node-test-file-summary-duration"`, `complete: true`, `node_version`,
`global_summary`, `tests`, `files`, and `by_file` rows containing `file`,
`success`, `counts`, `duration_ms` and `seconds` (`duration_ms / 1000`, unrounded).
These are native child-harness durations, not schema-1 summed testcase times.
Nested tests are not added again. Harness timing omits Node process startup and
work before harness initialization; sums are not full process wall time,
lower bounds or speedup predictions. The cumulative duration is not a file weight.

A separate runtime or timing lane is therefore unnecessary. Historical JUnit
without file attributes still cannot be repaired retrospectively: the planner
continues to refuse its missing identity. A new successful exact-head canonical
CI run must supply the native events before there is a usable CI corpus.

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
Canonical test operands and workflow routing are unchanged.

The audit accepts legacy `schema_version: 1` testcase sums or the distinct
schema-2 native-summary format above, never a mixture. Schema 2 also validates
completion/success metadata, counts and native duration-to-seconds consistency.
Both require `by_file` rows with safe relative
`file` paths and numeric finite nonnegative `seconds`. Every current inventory
file must occur exactly once; missing, unknown or duplicate rows fail.
Zero is valid; aggregate overflow is rejected. Shard count must be a positive
safe integer no greater than file count. LPT assigns descending measured
per-file seconds in the input's declared metric, with code-unit path ties and lowest shard
index load ties. All-zero inputs can leave shards empty under that tie rule.
Legacy reporter rounding is retained; native seconds retain their precision.
No missing measurements are guessed. Schema-2 plans carry the metric and
`summed_file_harness_seconds`; schema-1 plans keep `summed_testcase_seconds`.

Invalid inputs exit 2 before touching an existing output. Input/output aliases
(including symlinks and hard links) are refused by both tools. The postprocessor
also refuses collisions between its summary and JSON outputs. Local output writes are not
a transaction against concurrent filesystem mutations; use a dedicated
output path in a trusted local workspace.

Schema-1 validation scope remains **per-file reconciliation only**.
Schema 2 additionally checks native summary structure, reported success and
aggregate counts. Neither certifies XML validity, successful completion of the
later convergence command, run identity, source fingerprints or provenance.
A same-path source change or forged timing rows can pass;
exact-SHA successful complete CI evidence must still be collected and verified
separately before any future routing proposal. Local observations are not
trusted CI evidence. Nested testcase sums can overlap and are neither
wall-clock estimates, lower bounds nor speedup predictions. No run/SHA or
measured weights are invented or committed by this tool.
