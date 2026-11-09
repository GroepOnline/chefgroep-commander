# Plugin (portable skills)

## Purpose

`packages/plugin` is the portable Commander plugin: ten governed workflow
skills for client harnesses. It is packaged into the release companions as a
checksummed zip (`chefgroep-commander-plugin-<tag>.zip`) with `plugin.json`,
`mcp.json` and `.codex-plugin/plugin.json` identity files verified against the
release manifest.

## Skills

| Skill | Workflow |
| --- | --- |
| `commander-connect` | Connect a client to a configured gateway. |
| `commander-desktop` | Desktop/session operations. |
| `commander-execution` | Bounded execution workflows. |
| `commander-files` | Guarded file mutation workflows. |
| `commander-jobs` | Job inspection and control. |
| `commander-release` | Release/evidence workflows. |
| `commander-targets` | Target provisioning workflows. |
| `commander-tasks` | External-agent task workflows. |
| `commander-webmcp` | WebMCP surface workflows. |
| `commander-workspace` | Workspace inspection/mutation workflows. |

Skills carry `SKILL.md`, `agents/`, `references/` and icons. Endpoint and
registered-app mapping remain deployment configuration, never credentials.

## Modification

Change a skill's contract with its references and packaging tests together;
`tests/skills/*.test.mjs` is a separate suite (`npm run test:skills`). Do not
embed hostnames, tokens or fleet topology in skill text.

## Scope and history

Skill container without a `package.json` manifest; the root release tooling
owns its packaging identity. See [Packages](Packages.md) and
[deployment](Deployment.md).
