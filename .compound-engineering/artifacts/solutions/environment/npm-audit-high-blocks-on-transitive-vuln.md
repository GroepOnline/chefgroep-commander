---
title: npm audit --audit-level=high fails the security lane on a transitive vuln — fix is the package.json override plus lockfile, not a suppression
date: 2026-10-31
category: environment
module: npm-audit
problem_type: ci-failure
component: dependencies
severity: high
applies_when:
  - the security job fails at 'npm audit --audit-level=high'
  - the flagged package is not a direct dependency but arrives transitively
  - the same audit failure recurs across PRs after a new GHSA is published
tags:
  - npm-audit
  - transitive-vulnerability
  - package-json-overrides
  - follow-redirects
  - security-lane
---

# `npm audit --audit-level=high` blocks the security lane on transitive vulns

Observed 2026-10 on `GroepOnline/chefgroep-commander` — same failure class hit
the security lane twice: first on the PR #216 CI run, then again on PR #244's
run. The recurring class is a newly published advisory against a transitively
pulled package, not a regression in the PR's own code.

- `.github/workflows/ci.yml` runs `npm audit --audit-level=high` (plus the
  `--prefix packages/mcp-cloudflare` variant) in the security job. Any high
  advisory against the resolved tree fails the lane, including advisories
  published after the branch was pushed.
- Concrete instance: GHSA-mrwp-f3q8-3g9p flagged `follow-redirects <= 1.16.1`.
  The package is not a direct dependency — it arrives via `@daytona/sdk` →
  `@daytona/api-client` → `axios` (`"follow-redirects": "^1.16.0"` in the
  axios package-lock entry), so `npm install axios@latest`-style bumps do not
  lift it past the advisory range reliably.
- Fix (commits c2ad6a4 / 677768d, landed via PR #244): pin the package through
  the `overrides` block in `package.json` — `"follow-redirects": "1.16.2"` —
  and regenerate `package-lock.json` in the same commit. Changing only
  `package.json` leaves the lock resolving the vulnerable version; changing
  only the lock is overwritten on the next install. Both files move together.
- Overrides are blunt: they rewrite the version for every consumer in the
  tree. Keep the entry scoped to the advisory bump and remove it when the
  direct parents all require a safe range.

## Working routes

1. Run `npm audit --audit-level=high` locally before pushing dependency or
   lockfile changes — it is the same gate CI runs and catches the class
   before the push.
2. When a high advisory lands on a transitive package, add/bump the
   `overrides` entry in `package.json`, run `npm install` to regenerate
   `package-lock.json`, and commit both together.
3. Do not weaken the audit level, add an allowlist, or skip the security job
   to turn the lane green — the override is the minimal, reviewable fix.
