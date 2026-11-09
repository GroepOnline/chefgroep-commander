# By the numbers

Data collected on **2026-11-09**. Snapshot: `main@1f75f588`, product version `0.3.9`. These are source/history measurements, not runtime performance, test coverage percentages or individual contribution rankings. Subsystem tables below retain the earlier **2026-09-24 @603dc02** measurement where noted; refreshing them is a mechanical re-run, not analysis.

## Size

The measured first-party implementation contains about **262 source files and 53,050 physical lines**, plus **~223 test-tree code files** under the definitions below. There are **19 Node package manifests**, the `packages/plugin` skills container **and 2 Rust crates**.

| Language | Source files | Physical lines |
| --- | ---: | ---: |
| JavaScript (`.js`+`.mjs`) | 183 | 35,141 |
| TypeScript | 35 | 7,571 |
| Rust | 8 | 5,422 |
| Shell | 35 | 3,927 |
| HTML | 3 | 338 |
| SQL | 1 | 101 |

```mermaid
xychart-beta horizontal
    title "First-party physical source lines"
    x-axis ["JavaScript", "TypeScript", "Rust", "Shell", "HTML", "SQL"]
    y-axis "Lines" 0 --> 22000
    bar [20677, 7576, 4696, 1965, 242, 101]
```

Source scope is tracked implementation files beneath `packages/`, `crates/`, `scripts/` and `deploy/` with JavaScript, TypeScript, Rust, shell, Python, SQL, HTML or CSS suffixes. External test paths and test/spec filenames are excluded from source. Physical lines include blanks/comments and inline Rust tests. No Python/CSS files contributed to this selected source set.

Test-tree code files include helpers and fixtures, not just runnable test cases. The ratio 147/201 = **0.73** is therefore an inventory ratio, not coverage. Configuration counts tracked JSON/YAML/TOML outside `vendor/`, `wiki/` and `docs/`; they include manifests and lockfiles. Donor code, node_modules, runtime data, the existing wiki and this generated wiki are excluded.

## Activity

Local HEAD history contains **266 reachable commits**, beginning **2026-08-23**. The two available calendar months contain 89 commits in August and 98 in September through the collection date.

| Week beginning Monday | Commits by author date |
| --- | ---: |
| 2026-08-17 | 9 |
| 2026-08-24 | 57 |
| 2026-08-31 | 84 |
| 2026-09-07 | 15 |
| 2026-09-14 | 20 |
| 2026-09-21 | 2 |

The first and last weeks are partial. The September 20 release-workflow commits precede a September 23 parent in graph order, so dates alone do not define ancestry. Counts describe this local branch, not repository traffic or hours worked.

## Churn

For **2026-06-26 through 2026-09-24**, the highest measured implementation/configuration path churn is below. The repository history starts inside that window; initial additions contribute heavily.

| Path | Added + deleted lines | Nonempty numstat entries |
| --- | ---: | ---: |
| `packages/gateway/src/server.mjs` | 2,587 | 25 |
| `crates/commanderd/src/snapshot.rs` | 2,146 | 3 |
| `packages/mcp-compat/src/server.ts` | 1,215 | 2 |
| `crates/commanderd/src/process.rs` | 968 | 5 |
| `scripts/canary-runtime-collector.mjs` | 925 | 2 |
| `packages/protocol/schema/v1.json` | 885 | 4 |

Computed from Git's default `log --numstat` traversal, restricted to the same top-level implementation directories and excluding nested test paths. This is summed textual change, not a defect rate. Merge diff behavior and initial imports make cross-path comparisons approximate.

## Bot-attributed commits

**14 of 187 commits (7.5%)** have an author/committer name containing `[bot]`, or a `Co-authored-by:` trailer containing `[bot]`.

This is a reproducible **lower bound on explicitly bot-attributed work**, not the percentage of code written by AI. Inline assistants leave no necessary Git trace; automated identities without the bracketed marker are excluded. No person-level ranking is inferred from the result.

## Complexity

| Subsystem | Source files | Average physical lines/file | Direct exported declarations |
| --- | ---: | ---: | ---: |
| `packages/protocol/` | 8 | 123.1 | 44 |
| `packages/gateway/` | 13 | 252.3 | 37 |
| `packages/jobs/` | 21 | 114.5 | 55 |
| `packages/tasks/` | 5 | 112.4 | 13 |
| `packages/execution/` | 5 | 212.4 | 14 |
| `packages/execution-workspace/` | 1 | 214.0 | 2 |
| `packages/files/` | 12 | 109.7 | 34 |
| `packages/policy/` | 11 | 119.9 | 30 |
| `packages/audit/` | 4 | 152.5 | 10 |
| `packages/evidence/` | 1 | 243.0 | 8 |
| `packages/targets/` | 11 | 176.5 | 40 |
| `packages/ingress/` | 3 | 48.7 | 7 |
| `packages/ingress-openai-tunnel/` | 11 | 98.2 | 35 |
| `packages/screen/` | 2 | 221.0 | 11 |
| `packages/mcp-compat/` | 39 | 219.4 | 144 |
| `crates/commanderd/` | 7 | 656.1 | Not measured by JS rule |
| `crates/protocol/` | 1 | 103.0 | Not measured by JS rule |

Export counts are lexical `export class/function/const` declarations, including async functions, across implementation files. They omit export lists/re-export aliases and do not claim the exact public package API size. Rust symbol counts need a different analysis.

The longest acyclic chain found in static relative imports/re-exports spans **12 files**:

```text
packages/gateway/src/cli.mjs
packages/gateway/src/server.mjs
packages/tasks/src/index.js
packages/tasks/src/runner.js
packages/jobs/src/supervisor.js
packages/jobs/src/run-audit.js
packages/audit/src/index.js
packages/audit/src/store.js
packages/protocol/src/index.js
packages/protocol/src/execution-identity.js
packages/protocol/src/request-identity.js
packages/protocol/src/canonical.js
```

This graph excludes dynamic imports, external dependencies and paths not resolved directly to tracked source. Barrel imports can lengthen the chain without adding runtime work. It is a navigation/maintenance signal, not cyclomatic complexity.

`crates/commanderd/src/snapshot.rs` has 2,125 physical lines and `packages/gateway/src/server.mjs` has 1,725. Both deserve focused review when touched; size alone is not evidence of bad design.

## Attribution limits


See [architecture](System-Architecture.md), [packages](Packages.md), [dependencies](Reference-Dependencies.md) and [lore](Lore.md).
