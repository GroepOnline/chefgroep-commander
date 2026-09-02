---
name: chefgroep-commander-compound-engineering
description: 'ChefGroep Commander CE overlay facts: artifacts root, pulse ChefGroep Commander, work engine off, no grok-cli, Pi never Cursor plugin or cursor-agent. Chains to compound-engineering-meta.'
role: satellite
ambient: true
extends: compound-engineering-meta
invocable-by:
  - user
  - agent
  - subagent
disable-model-invocation: true
context:
  project_types:
    - chefgroep-commander
    - company-control
  file_patterns:
    - '.compound-engineering/**'
  tools: []
  repos:
    - /home/joep/Code/GroepOnline/chefgroep-commander/repo
  signals:
    - pattern: 'ce-plan|ce-work|/lfg|/ce-compound|/principle|compound-engineering'
      weight: 0.9
chains:
  skills:
    - compound-engineering-meta
    - principle-meta
owner: chefgroep
plane: company-control
domain: agent-runtime
risk: read-only
last_reviewed: '2026-08-29'
---

# chefgroep-commander-compound-engineering

Project layer for Compound Engineering in ChefGroep Commander. Procedure
lives in `compound-engineering-meta`. Principles via `principle-meta`.

## Project facts (this repo only)

- Tracked: `.compound-engineering/config.yaml` (`docs_root: .compound-engineering/artifacts`)
- Local: gitignored `config.local.yaml` — leave `cross_model_peer` unset
- Pulse: ChefGroep Commander. Signaal: `.compound-engineering/DESIGN.md`
- `auto_babysit: false`. Ship with `kater_pr_gate`, not `ce-babysit-pr`
- `work_engine_mode: off`. `harness: grok` is grok-cli, not Cursor Grok
- Learnings: `.compound-engineering/artifacts/solutions/` (`/ce-compound`)
- Browser: MCP `chefgroep-browser`, not `ce-test-browser`

## Quirks / deviations

- Pi, Codex, Claude: never enable the Cursor plugin, never spawn `cursor-agent`, never copy `cursor-grok-*` into yaml. Pi models: `~/.pi/agent/AGENTS.md`.
- After a verified fix: `/ce-compound`. Recurring rule: `/principle` → `principle-encode-lessons-in-structure`.
- Native Cursor plugin stays disabled in `.cursor/settings.json` while the overlay exists.

## Escalation

- Overview: `~/.agents/skills/compound-engineering-meta/OVERVIEW.md`
- Full: `~/.agents/skills/compound-engineering-meta/SKILL.md`
- Principles: `~/.agents/skills/principle-meta/SKILL.md`
