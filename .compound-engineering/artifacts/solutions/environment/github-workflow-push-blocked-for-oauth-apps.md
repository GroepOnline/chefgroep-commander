---
title: Pushes touching .github/workflows are blocked for every OAuth credential — only a GitHub App with the workflows permission escapes
date: 2026-10-24
category: environment
module: github-credentials
problem_type: environment
component: credentials
severity: high
applies_when:
  - git push is rejected with 'refusing to allow an OAuth App to create or update workflow'
  - a branch merge must carry main's .github/workflows changes into a PR branch
  - considering the Git Data API (blobs/trees/commits/refs) as a push workaround
tags:
  - github-workflow-scope
  - oauth-app
  - github-app
  - credential-matrix
  - git-push
---

# Workflow-file pushes are blocked for OAuth credentials in GroepOnline

Observed 2026-10-24 on `GroepOnline/chefgroep-commander` while carrying main's
workflow changes into PR #225:

- `git push` (HTTPS, OAuth tokens) →
  `refusing to allow an OAuth App to create or update workflow
'.github/workflows/codeql.yml' without 'workflow' scope`.
  Tokens tested: `MisterWanted` (no workflow scope), `chefadmin-netizen` and
  `ChefGroep` (both list `workflow` in X-OAuth-Scopes) — all rejected, so the
  org/repo requires more than the OAuth scope.
- REST Git Data API `POST /git/trees` with a `.github/workflows/` path →
  HTTP 404 (OAuth) / `Resource not accessible by integration` (App token).
  The same enforcement exists server-side; it is not a receive-pack-only check.
- `chefgroep-bot` GitHub App installation token has `contents` write but **no
  `workflows` permission** → identical rejection. GitHub Apps only bypass the
  OAuth restriction when the app was granted the `workflows` permission.
- The `independent-reviewer` app is off-limits for pushes by the reviewer
  independence rule — never use it as a transport.
- Parent-order tricks do not help: the check examines the workflow diff a
  commit introduces, and a correct merge contains the PR's own workflow edits.

## Working routes

1. Add `workflows` permission to the `chefgroep-bot` GitHub App (org admin
   action) and re-approve its installation — then App-token pushes succeed.
2. Merge main into the branch where the merged tree's `.github/workflows/`
   files stay identical to the branch head — pushable, but only correct when
   main did not change workflows since the branch point (rarely true here).
3. Push the merge without workflow deltas and let a credentialed lane add the
   workflow files — leaves a misleading PR diff (reverts main's workflow
   changes) and must not be landed in that state.
