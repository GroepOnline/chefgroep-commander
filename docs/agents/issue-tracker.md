# Issue Tracker

GitHub Issues is the issue tracker for `GroepOnline/chefgroep-commander`.

Run GitHub operations from this repository clone with `gh`; the configured Git remote supplies the repository context. Prefer explicit issue reads before mutation, and keep issue bodies/comments free of secrets, raw environment dumps, and large terminal output.

## Conventions

- Create, read, update, label, comment on, and close issues with the corresponding `gh issue` commands.
- Treat pull requests as implementation/review surfaces, not as the default feature-request intake surface.
- Preserve the repository's existing label vocabulary. Workflow setup must not rename, delete, or replace labels merely to match another tool's preferred names.
- A future repo-local triage capability may define a mapping from canonical triage roles to repository labels. Until such a `triage` skill exists in this repository, there is no `docs/agents/triage-labels.md` contract and agents must not assume labels such as `needs-triage` or `ready-for-agent` exist.
- When a workflow needs a label that is not documented or present, inspect the live repository labels first instead of inventing one.

## Label set

`.github/labels.json` declares the triage labels. The `Sync repository labels` workflow creates or updates them on `main`; it never deletes or renames a label.

- Priority: `priority:P0` to `priority:P3`. Give each triaged issue one priority.
- Type: the existing `bug`, `enhancement`, `documentation` and `question`, plus `chore` and `security`.
- Area: `area:*`, one per affected architecture area (see the label descriptions).
- `ci-failure-class`: set by the CI failure ledger. The ledger keeps one open issue per failure class and closes newer duplicates.

Issue forms in `.github/ISSUE_TEMPLATE/` apply the type label. `gh issue create --body` skips the forms, so set labels explicitly there.

## Repository resolution

Use the current clone's Git remote as the authority for repository identity. Do not hard-code a fork or a different organization when running tracker operations from this checkout.

## Durable evidence

GitHub holds issue/PR state. Repository documents should contain stable conventions and references, not copied snapshots of mutable issue state. Exact-head CI and review evidence remains SHA-scoped per `AGENTS.md`.
