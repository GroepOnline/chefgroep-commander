---
title: the CI failure ledger filed one tracking issue per run — issue-search dedup missed parenthesized class titles, and the REST fix left a per-run close cap of 30 against a 150-issue backlog
date: 2026-11-07
category: ci
module: ci-failure-ledger
problem_type: ci-failure
component: workflows
severity: medium
applies_when:
  - the repository has many open 'Recurring CI failure class: <job>/<step>' issues for the same class
  - the ledger's reconcile step reports success while duplicates stay open
  - a class title contains parentheses, e.g. 'Analyze (actions)/Perform CodeQL Analysis'
tags:
  - ci-failure-ledger
  - dedup
  - github-issues
  - gh-search
  - ci-failure
---

# The failure ledger kept filing the same class

Observed on `GroepOnline/chefgroep-commander`: 146 open tracking issues across
13 classes (#276–#494), up to 60 open issues for a single class.

Two separate causes, both silent:

1. **Issue-search dedup.** The original reconcile asked GitHub's issue search
   (`gh issue list --search "<title>"`). Parentheses in a class title
   (`Analyze (actions)/Perform CodeQL Analysis`) are search syntax, and the
   search index lags new issues, so the lookup missed the existing issue and
   filed a new one on every hourly run. Fixed by listing issues through the
   REST list endpoint (`issues?state=all&per_page=100`, paginated, PRs
   filtered) and matching the exact title in `planIssueActions`
   (`scripts/ci/failure-classes.mjs`). Never reintroduce issue search here.
2. **A fixed close cap with no report.** Even with exact-title matching, each
   run closed at most 30 duplicates and printed nothing about the remainder, so
   a backlog larger than 30 looked like "dedup does not work" while every run
   was green. The cap is now explicit (`CLOSE_LIMIT`, default
   `DEFAULT_CLOSE_LIMIT = 200` in the script), bounded again by a wall-clock
   budget (`CLOSE_BUDGET_SECONDS`), spaced 1s apart to stay under GitHub's
   secondary rate limit, retried once per close, and anything deferred or
   failed is reported (`::warning::deferred …`, non-zero exit on failures).
   A single transient close error no longer aborts the rest of the backlog
   through `set -e`.

## Working routes

1. Diagnose from the reconcile step log, not from the issue list: the log shows
   `planned duplicate closes: N (limit …, budget …s)`, each `✓ Closed issue`,
   and a deferred warning. `closed` without a warning means the backlog is done.
2. Re-run `node scripts/ci/failure-classes.mjs issue-plan issues.json
   recurring.txt --label ci-failure-class --close-limit 200` locally against a
   saved `/issues?state=all` payload to preview actions without writing.
3. Keep exactly one open, labeled issue per class. A closed issue still
   suppresses a new one by design (`planIssueActions` never re-files a class),
   so do not close the canonical issue to "clean up" — that silences the class
   permanently.
