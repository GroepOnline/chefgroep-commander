## Problem

<!-- Who is affected and what it costs. Link the issue: Closes #123. -->

## Linear

<!-- Matching Linear issue id in 1groeponline/1GR (for example 1GR-XXXX), also used in branch/PR titles. For untracked chores, apply label `ci:no-linear-issue` and add a `LINEAR-EXEMPT: <reason>` line. -->

## Changes

<!-- The mechanism, not a file list. -->

## Evidence

<!-- Exact head SHA and the gates you ran on it (AGENTS.md "Validation routing"). Name any gate you could not run and why. -->

## Security and egress

<!-- New network calls, secrets, capabilities or exposed interfaces. Write "none" when there is no impact. -->

## Risks

<!-- Remaining risks and rollback. For a PR above the pr-policy size limits, add an OVERSIZE-JUSTIFICATION: line. -->

## Checklist

- [ ] Tests cover the changed behavior.
- [ ] `npm run lint`, `node scripts/check-version-sync.mjs` and `node scripts/generate-agent-graph.mjs --check` pass.
- [ ] No unexplained external network calls, and no secrets in code, logs or audit text.
- [ ] Docs or an ADR changed when a design decision changed.
- [ ] This PR deploys nothing: no fleet migration, no `workflow_dispatch`, no live-environment change.
