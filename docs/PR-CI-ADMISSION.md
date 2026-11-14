# PR admission and CI routing

CI budget is enforced by `.github/scripts/pr-policy.mjs` in the required CI workflow.
A PR with more than 50 files, 2,000 changed lines or 20 commits fails before full CI unless a maintainer applies `ci:oversize-approved` and the PR body has a substantive `OVERSIZE-JUSTIFICATION:` line.
Only safe root/docs/wiki Markdown files use the `docs` lane. Executable skill, workflow, generated-graph and package/lockfile changes never count as docs-only.

Code PRs run quality, Node tests, Node compatibility, native tests, security and an X64 artifact smoke. Pure docs PRs skip the heavy matrix but still require the always-present `merge-gate` and a passing policy check.
CodeQL only runs on PRs touching JavaScript/TypeScript, Actions or Node manifests, and rejects drafts/large PRs before matrix allocation. It still runs on `main` and on its schedule.
Full immutable dual-target release artifact builds run on protected `main`, version tags and explicit manual dispatches, not ordinary PRs; PR code already has an exact-head native artifact smoke in CI.

Do not use a `docs:` PR title as a substitute for the changed-file allowlist. Do not remove `merge-gate` or `node-compat` from branch protection. After merge, validate a docs-only PR, a mixed code PR and an oversized PR against the actual GitHub checks before enabling more repositories.

## Local hook gotchas

- The `pre-commit` hook runs `lint-staged` (Prettier on `*.md`, `*.yaml`,
  `*.json`) and rewrites staged files. Format new docs/config files yourself
  (`npx prettier --write <file>`) before staging, or the hook edits your diff —
  and `npm ci --ignore-scripts` never installs the hooks, so run
  `npm run prepare` after install or the gates are silently skipped.
- The CI `security` job runs `gitleaks dir .` (default ruleset): it flags any
  high-entropy ~64-hex literal as a generic secret, including dummy values and
  test vectors in source, YAML comments and tests. Build fixture digests by
  construction (`'ab'.repeat(32)`) instead of pasting hex constants.
- `release-tag-ownership` treats `AGENTS.md` as product source: agent-doc edits
  after a release tag need a version bump; keep operational notes under
  `docs/`, `wiki/`, `tests/` or `.devin/` (metadata allowlist) instead.
