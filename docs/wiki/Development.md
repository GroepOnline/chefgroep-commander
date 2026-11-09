# Development

This section collects the repository's technical setup, validation, debugging and implementation conventions. The operator checkout is source, not an installed Commander runtime.

## Workspace and edit loop

1. Use the product Git root. Linked worktrees belong in the sibling layout documented by `docs/WORKSPACE.md`, never in a nested repository.
2. Read the owning package, tests and applicable architecture decision before changing behavior.
3. Change behavior and focused tests together.
4. Run focused Node tests locally when supported; route native and container checks through the declared CI runner lanes.
5. Review security, egress, process-lifecycle and mutation-concurrency effects.

Use `node --test --test-reporter spec tests/<area>/<name>.test.mjs` for a focused Node test. Do not use `npm test -- <path>` to narrow the root suite: it appends to an enumerated command chain.

## Runtime boundary

Source state, release artifacts and observed runtime state are separate. `.github/workflows/ci.yml` defines the validation lanes, `docs/RELEASE.md` defines immutable artifacts and `docs/MIGRATION.md` defines activation and rollback. Check the exact commit under test before interpreting CI or runtime evidence.

Continue with [testing](Development-Testing.md), [debugging](Development-Debugging.md), [patterns and conventions](Development-Patterns-and-Conventions.md) and [tooling](Development-Tooling.md).
