---
module: provenance
problem_type: measurement-and-encoding
tags: [unique-diff, census, ce-optimize, tests]
---

# Unique-diff census cost lives in repeated git walks

Ahead-count and three-dot leftover patches are not uniqueness. The unique-diff
classifier already encodes class A/B/C. Repeating `classifyUniqueRefs` and
`naiveUniqueness` once per assertion was ~65% of focused census wall time.

## What to do

1. Snapshot classify + the uniqueness stats classify already computed in
   `test.before`. Do not re-walk 15 refs per assertion.
2. For origin-prefix geometry, `git clone --local` the shared fixture and fetch
   only the heads you need. Do not call `buildCensusRepo()` a second time, and
   do not mutate the shared fixtureDir.
3. Prove live origin classification with
   `node scripts/evaluate-unique-diff-census.mjs`, not with more FOUNDATION
   prose. Gates are structural (recovery class C by name, Daytona
   hold-without-PR, empty `--base` fail-closed, `cursor/*-8400` never land,
   origin HEAD skipped). Do not pin GitHub PR numbers.
   Any failed or missing guard, or nonzero mismatch count, must return a nonzero
   exit code even when the fixture tests and live classification complete.
4. Do not nest worktrees under the product checkout. Cloud stays serial in-place.

## Measured (2026-09-12, `cursor/optimize-unique-diff-census-8c6e`)

- Baseline median `census_test_ms`: 2278 (samples 2319, 2271, 2278)
- Keep-time H3 median: 488
- Confirmation median on HEAD `b6d5fae`: 562 (samples 556, 562, 564)
- Confirmed original-to-final: 2278 → 562 (−75%)
- Live: 16 origin remotes, 0 structural mismatches
- H4 `commit-tree` empty ahead commits: reverted (regressed)

Live `gh` is not an `npm test` dependency.
