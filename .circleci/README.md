# CircleCI on-demand CI fallback

OCI ARC (`chefgroep-ci-ephemeral`, `chefgroep-ci-oci`) remains the primary execution target. CircleCI is a **manually activated, source-only** validation route when a proven OCI runner/queue incident prevents a required check from running. It does not replace required GitHub checks and does not merge or deploy.

The `manual-fallback` workflow defaults to **off** (`run_fallback: false`). Avoid configuring automatic push/PR triggers to run duplicate jobs. To set up the standalone CircleCI project, an administrator must connect the existing GroepOnline repository through the CircleCI GitHub App and point the pipeline config source and checkout source at this repository and `.circleci/config.yml`. Use an explicit manual trigger with `run_fallback: true` on the affected source branch after the CI integration has been verified; do not use a production or release trigger.

A successful CircleCI run is supplemental evidence. Existing GitHub branch protection and required-check gates remain authoritative. Use a deliberate, separately reviewed GitHub branch-protection change if the organization wants CircleCI checks to become official replacement gates; this PR does not alter them.
