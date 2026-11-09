# docs/wiki — canonical wiki layer

This directory is the single consolidated wiki for Commander, merged on
2026-11-09 from the former `wiki/` core pages and the generated `droid-wiki/`
snapshot. It is published to the GitHub wiki
(`GroepOnline/chefgroep-commander.wiki.git`).

## Conventions

- File names are GitHub-wiki page names: flat, capitalized, dash-separated
  (`Packages-Gateway.md`, `2026-09-19-Current-State.md`). New pages must keep
  that form or they will not map cleanly onto the wiki.
- Internal links keep the `.md` suffix in this repository (`[x](API.md)`); the
  publish step strips it for the GitHub wiki.
- Links to other repo documentation use relative paths (`../ARCHITECTURE.md`,
  `../../README.md`, `../../wiki/Agent-Graph.md`); the publish step rewrites
  them to absolute `github.com/.../blob/main/` URLs or wiki page links.
- Dated snapshot pages (`2026-09-19-*`) are historical evidence: do not silently
  rewrite their claims. Reference pages describe current contracts — update
  them with the code.
- Generated pages (`wiki/Agent-Graph.md`, `wiki/Code-Graph.md`) are owned by
  `scripts/generate-agent-graph.mjs` and stay in `wiki/`; this layer links to
  them, and the publish step copies their current content.

## Provenance

| Former location | Destination |
| --- | --- |
| `wiki/Home.md`, `_Sidebar.md` | `Home.md`, `_Sidebar.md` (rewritten) |
| `wiki/System-Architecture.md` + `droid-wiki/overview/architecture.md` | `System-Architecture.md` |
| `wiki/Design-Rationale.md` + `droid-wiki/background/{decisions,index}.md` | `Design-Rationale.md` |
| `wiki/Execution-Lifecycle.md` + `droid-wiki/features/execution.md` | `Execution-Lifecycle.md` |
| `wiki/Security-and-Policy.md` + `droid-wiki/{security,features/security}.md` | `Security-and-Policy.md` |
| `wiki/Operations-and-Evidence.md`, `Improvement-Plan.md` | same names, updated |
| `wiki/2026-09-19-*.md` (7) | same names, dated snapshot preserved |
| `droid-wiki/overview/{getting-started,glossary}.md` | `Getting-Started.md`, `Glossary.md` |
| `droid-wiki/{api,deployment,how-to-monitor,by-the-numbers,lore}.md` | `API.md`, `Deployment.md`, `Monitoring.md`, `By-the-Numbers.md`, `Lore.md` |
| `droid-wiki/background/migration.md` | `Migration.md` |
| `droid-wiki/features/{index,snapshots-search,target-provisioning,transport}.md` | `Features.md`, `Feature-*.md` |
| `droid-wiki/packages/*.md` | `Packages.md`, `Packages-*.md` (+5 new module pages) |
| `droid-wiki/reference/*.md` | `Reference.md`, `Reference-*.md` |
| `droid-wiki/development/*.md` | `Development.md`, `Development-*.md` |
| `wiki/{Agent-Graph,Code-Graph,Code-Graph-2026-09-09-Archive}.md` | not duplicated here; linked to `../../wiki/` and copied at publish time |

The legacy `wiki/` directory remains in place: two of its files are CI-generated
outputs with a fixed output contract, and release tooling archives it. The
`droid-wiki/` directory is retained unmodified as the original generator
snapshot until a regeneration lane exists.
