---
title: CodeQL SARIF upload requires verified code-scanning entitlement and explicit opt-in
date: 2026-11-04
category: environment
module: codeql-workflow
problem_type: ci-failure
component: workflows
severity: high
applies_when:
  - the Analyze (actions|javascript-typescript) job fails in the 'Perform CodeQL Analysis' step at 'Uploading code scanning results'
  - the step log ends with 'Advanced Security must be enabled for this repository to use code scanning'
  - code-scanning entitlement is unavailable or has not been verified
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
- Fix (PR #296): `github/codeql-action/analyze` with `upload: false` and
  `output: sarif-<lang>` so SARIF is emitted locally. The upload runs only when
  repository variable `CODEQL_SARIF_UPLOAD_ENABLED` equals `true`; otherwise
  the SARIF is archived as a workflow artifact. An administrator must verify
  GHAS or standalone Code Security entitlement before setting that variable.
  The workflow does not probe entitlement automatically: `GITHUB_TOKEN` cannot
  reliably read `security_and_analysis` on a private repository. A null field
  alone does not prove entitlement is absent.
- Do not confuse this class with runner or spend issues: hosted-minute
  billing and the upload gate are separate axes (see ci-runners
  `docs/ACTIONS-BILLING.md`).

## Working routes

1. Before changing `codeql.yml` or adding `codeql-action` upload steps to any
   workflow, keep `upload: false` on `analyze` and gate the upload step on the
   explicit repository-variable opt-in — `scripts/ci/check-codeql-upload-gate.mjs`
   (prepush `ci/codeql-upload-gate`) fails the push otherwise.
2. To inspect findings without GHAS, download the `codeql-sarif-<lang>-<run>`
   workflow artifact and open the SARIF locally.
3. Enabling GitHub Advanced Security is an org-billing decision, not a routing
   or workflow decision — do not weaken or delete the analysis to turn the
   lane green.
