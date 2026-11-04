---
title: Analyze/Perform CodeQL Analysis fails at the SARIF upload — code scanning upload requires GitHub Advanced Security on this private repo in the free org; emit SARIF locally and require explicit opt-in for upload
date: 2026-11-04
category: environment
module: codeql-workflow
problem_type: ci-failure
component: workflows
severity: high
applies_when:
  - the Analyze (actions|javascript-typescript) job fails in the 'Perform CodeQL Analysis' step at 'Uploading code scanning results'
  - the step log ends with 'Advanced Security must be enabled for this repository to use code scanning'
  - the repository is private in the free org (repos/<repo>.security_and_analysis is null)
tags:
  - codeql
  - ghas
  - sarif-upload
  - code-scanning
  - free-org
---

# CodeQL `Analyze` fails on the SARIF upload without GHAS

Observed 2026-11-04 on `GroepOnline/chefgroep-commander` — the same class hit
every PR repeatedly and was auto-filed as GH issues #276-295
(`Recurring CI failure class: Analyze (*)/Perform CodeQL Analysis`).

- The CodeQL analysis itself is not gated: it runs fine on the OCI ARC lane
  (`commander-ci-oci` / `chefgroep-ci-oci`). The failure is the final SARIF
  upload — a REST call with `GITHUB_TOKEN` that requires GitHub Advanced
  Security, which private repositories in a free org do not have. Runner
  location is irrelevant to the gate.
- Fix (PR #296): `github/codeql-action/analyze` uses `upload: never` and
  `output: sarif-<lang>` to emit SARIF without an implicit or failure-path
  upload. By default, `actions/upload-artifact` archives the SARIF. An
  administrator can explicitly set `CODEQL_SARIF_UPLOAD_ENABLED=true` only
  after verifying an eligible code-scanning entitlement; that option runs
  `github/codeql-action/upload-sarif`. The workflow token cannot reliably
  read `security_and_analysis`, so entitlement is not automatically inferred.
- Do not confuse this class with runner or spend issues: hosted-minute
  billing and the upload gate are separate axes (see ci-runners
  `docs/ACTIONS-BILLING.md`).

## Working routes

1. Before changing `codeql.yml` or adding `codeql-action` upload steps to any
   workflow, keep `upload: never` on `analyze` and gate each `upload-sarif` step
   on exactly `vars.CODEQL_SARIF_UPLOAD_ENABLED == 'true'`.
   `scripts/ci/check-codeql-upload-gate.mjs` parses every workflow as YAML and
   checks this. It runs in the local pre-push hook and in the `quality` job of
   `ci.yml` (step `CodeQL SARIF upload gate`); CI installs with
   `npm ci --ignore-scripts` and `HUSKY=0`, so the hook alone never runs there.
   The gate is a static check of workflow source. It does not verify GitHub
   entitlement, and a successful CodeQL run only shows that analysis and SARIF
   archival completed.
2. To inspect findings without code-scanning entitlement, download the
   `codeql-sarif-<lang>-<run_id>-<run_attempt>` workflow artifact and inspect
   the SARIF locally.
3. Enabling GitHub Advanced Security is an org-billing decision, not a routing
   or workflow decision — do not weaken or delete the analysis to turn the
   lane green.
