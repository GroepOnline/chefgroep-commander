# Devin Next, MCP and autoresearch audit — 2026-10-17

Source baseline: `8c104f981cef157f48ade6c78f701e8ac167b283` (`origin/main` at task start).
Execution identity: laptop `joep`; isolated branch `feat/devin-mcp-autoresearch-20261017`.
The live Git root is the nested `repo` checkout; the original dirty checkout was
preserved. No native builds, containers, new services or fleet changes were made.

## Retained experiment

Hypothesis: a failed or malformed benchmark must never look like a successful
optimization. The baseline evaluator returned exit status zero for failing checks,
failed measurement, missing/non-finite/duplicate metrics, stderr metric spoofing,
and corpus/sample-count drift. The candidate rejects invalid results and reads
metrics only from stdout. It fixes the workload at 1,600 corpus files, 200 hits and
nine measured searches. Traversal counts must be exactly 1,600 files and 41 directories. Actual generated
content must retain 128,000 lines and 7,259,400 bytes; search time must be positive.

The deterministic challenge score improved **0/12 → 12/12**; cases and baseline OID
are in [the experiment result](2026-10-17-autoresearch-guards.json). This measures
harness correctness, not a product performance gain. Regression tests also cover
child signals/spawn failures and concurrent corpus isolation/cleanup.

A real guarded run on Node `26.12.0` returned `checks_passed=1`, `search_ms=164.182`,
`hits=200`, `files_visited=1600`, `dirs_visited=41`, `inner_runs=9`, and
`corpus_files=1600`, `corpus_lines=128000`, and `corpus_bytes=7259400`. Timings are a local snapshot, not a Node 22 CI result or a
before/after speed claim. Temporary corpora and check outputs now have unique
names and are removed on completion/failure.

The tracked `.auto` layout belongs to the legacy search experiment. The modern
portable autoresearch engine refuses initialization over that layout. Its files,
configuration and ignored history were preserved; no migration, detached loop or
persistent agent was started. The scope was audited using Luna workers with
parent-owned decisions and integration.

## Devin and live MCP evidence

Installed Devin Next is `1.126.0-next`, Codeium `1.48.2`, commit
`dfa4a2d639b8a05ab72387c12f1aafca1b4c3cb9`. The update endpoint advertised an older
build, so no downgrade was applied. Setup instructions distinguish Cascade's
shared user config from Devin Local's project config. The new `.devin` file is an
opt-in example, not an active connection declaration.

The shared local Devin MCP config was backed up before an atomic repair. Kater
now reads its existing credential through a private file reference; authenticated
MCP initialize and tools/list succeeded with 24 tools. The dead operator-hub
loopback entry was disabled; its retired Azure tunnel was not restarted.
Other entries were preserved. No secret values are stored in this repository.

The existing Commander development ingress returned healthy HTTP status, but the
existing local bearer received **401** on initialize. No broken Commander entry
was added. Configuration and wire checks do not prove the open Next window has
reloaded: background UI control was unavailable, and the active window was left
running. Installed Desktop Commander and gateway services were not restarted.

## Requested directory coverage

| Surface                 | Result                                                                                                                        |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `.auto`                 | Fail-closed evaluator, fixed workload, isolated temporary files and regression tests.                                         |
| `.circleci`             | Explicit opt-in fallback; no automatic paid job was enabled.                                                                  |
| `.claude`               | Checkout-local settings filename inspected; private content left untouched.                                                   |
| `.compound-engineering` | Portable overlay keeps `work_engine_mode: off`.                                                                               |
| `.cursor`               | First-party-only loopback MCP/bootstrap contract inspected; focused environment tests passed.                                 |
| `.factory`              | Tracked video tooling and local generated/cache filenames distinguished; no generated artifacts or session contents imported. |
| `.github`               | Existing OCI CI lane retained; Devin documentation/example included in graph refresh inputs.                                  |
| `.husky`                | Source hooks retained; generated hook shims ignored.                                                                          |
| `.orca-preparing`       | Empty local directory at inspection; no source change needed.                                                                 |
| `crates`                | Native search ownership checked from source; Rust validation delegated to declared CI.                                        |
| `deploy`                | Existing gateway/ingress boundaries retained; no deployment performed.                                                        |

## Validation and limits

The final affected suite passed 47/47: 27 autoresearch regressions, 13 Cursor
environment/lint coverage tests, and seven source graph tests. JavaScript syntax lint and source contract typecheck
passed on the laptop. Full canonical Node/Rust/security/artifact gates and merge
readiness remain tied to the PR head in CI. Review, source merge, artifact
publication and live deployment are distinct claims.
