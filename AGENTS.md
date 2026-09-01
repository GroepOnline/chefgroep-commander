# AGENTS.md

## Mission

Build ChefGroep Commander into a first-party distributed execution substrate. Desktop Commander MCP is a donor/reference, not the target architecture. See `README.md` and `docs/ARCHITECTURE.md`.

## Operating mode

Work autonomously. Inspect before changing. Prefer small reviewable commits grouped by architectural concern. Keep evidence in the repository. Do not stop for minor implementation choices when the docs already define the direction.

## Hard boundaries

- Do not modify or restart the currently installed Desktop Commander service on any fleet machine during bootstrap.
- Do not add external telemetry, analytics, hosted feature flags, onboarding callbacks or vendor remote dependencies.
- Do not copy service secrets into child process environments by default.
- Do not treat `blockedCommands`/regex matching as a security boundary.
- Do not expose device daemons on public interfaces.
- Do not auto-merge upstream Desktop Commander changes.
- Preserve upstream MIT notices/provenance for copied or substantially derived code.
- Do not put raw secrets, full env dumps or large terminal blobs into audit FTS, Linear or Brain.
- Do not turn every Commander capability into a new top-level Kater tool.

## Source of truth

Read in this order:

1. `README.md`
2. `docs/ARCHITECTURE.md`
3. `docs/SECURITY.md`
4. `docs/ROADMAP.md`
5. `docs/UPSTREAM-BASELINE.md`
6. Linear project `ChefGroep Commander`, starting at CHE-161.

If implementation choices conflict with these documents, write/update an ADR first instead of silently changing architecture.

## Engineering priorities

1. Evidence and compatibility baseline.
2. Remove telemetry, vendor remote, and headless bloat.
3. Stable versioned protocol and structured results.
4. Durable PTY/job supervision.
5. Transactional filesystem/search/snapshots.
6. Capabilities, secret isolation and Linux hardening.
7. Stateless gateway + private device routing.
8. One-call bounded task execution and ChefGroep integrations.

## Validation routing

- Use the repository execution contract as the source of truth: inspect the workflow file, its runner labels/capabilities, and the current exact-head CI run before probing a fleet host.
- Find the active workflow at `.github/workflows/ci.yml` and `release-artifact.yml`. List exact-head runs via `gh run list --workflow <file> --branch <branch> --commit <sha>`.
- Host-level SSH debugging is a fallback only when the declared runner lane is unavailable or the runner itself is the failing component.
- Evidence is SHA-scoped. After any head change, rerun the required gates and bind the evidence to the new head SHA; do not reuse green tests, approvals, or runtime evidence from an older commit as exact-head proof.
- - Use `merge-gate` SUCCESS plus an independent APPROVE on the same PR-head commit OID as the `exact-head latch` (see `CONCEPTS.md`). A review on an ungated SHA is not the latch. Anchored in `docs/adr/ADR-0009-sandbox-provider-target-fabric.md` and `.compound-engineering/artifacts/solutions/conventions/merge-gate-is-not-review-decision-or-combined-status.md`.

## Quality gate

Every lane must leave:

- tests for changed behavior;
- an explicit security/egress assessment when relevant;
- no zombie or orphan processes for process changes;
- no silent last-writer-wins file corruption for mutation changes (transactional write semantics from `docs/ARCHITECTURE.md` apply);
- updated docs or ADR when a design decision changes;
- a concise PR summary with evidence, Linear issue, and remaining risks.

## Branch and PR behavior

- Branch and PR titles carry the matching Linear issue id (e.g. `CHE-213 native embedded search`).
- Keep `main` deployable and documented.
- Open a draft PR early for large lanes; mark ready only when acceptance criteria are evidenced by the exact-head latch.
- Never cut a release or trigger a fleet migration from a feature PR; releases follow `docs/RELEASE.md`.

## Compound Engineering overlay

Compound Engineering overlay: `.compound-engineering/` (tracked `config.yaml`, gitignored `config.local.yaml`). Artifact root `.compound-engineering/artifacts/` (`solutions/`, `plans/`, YAML frontmatter `module` / `tags` / `problem_type`). Relevant when implementing or debugging in documented areas. `CONCEPTS.md` is shared domain vocabulary. Portable skills `~/.agents/skills/ce-*` and `lfg`. Project facts: `.cursor/skills/chefgroep-commander-compound-engineering`. Standing procedures: `/principle` → `principle-meta`. The native Cursor plugin is Cursor-only fallback when this overlay is absent — Pi, Codex, and Claude never enable it, never edit `.cursor/settings.json` for CE, never spawn `cursor-agent`, and never copy Cursor Task slugs (`cursor-grok-*`). Each CLI implements in-session with its own models (`work_engine_mode: on`).
