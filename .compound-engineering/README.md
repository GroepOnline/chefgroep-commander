# Compound Engineering overlay (chefgroep-commander)

This directory is the **repo overlay**. When it exists, portable `ce-*` skills
use these files. That is not the native Cursor plugin.

| File | Role |
| --- | --- |
| `config.yaml` | Tracked, CLI-portable. `docs_root`, ChefGroep pulse, babysit off, work-engine off. No Cursor Task slugs, no `cross_model_peer`. |
| `config.local.yaml` | Gitignored. Per-checkout. Keep peer/farm keys unset on Pi. |
| `config.local.example.yaml` | Upstream template. |
| `DESIGN.md` | Signaal tokens for `ce-explain` HTML. |
| `artifacts/` | CE plans, solutions, ideation, residuals. Not operator `docs/`. |

## Runtime (maximize)

1. Overlay present → `~/.agents/skills/ce-*` + `lfg`. Cursor may also disable the native plugin in `.cursor/settings.json`. Pi, Codex, and Claude never enable that plugin and never edit `.cursor/settings.json` for CE.
2. Artifacts: `.compound-engineering/artifacts/` (`solutions/` with YAML `module` / `tags` / `problem_type`). Capture after a verified fix with `/ce-compound`. Refresh with `/ce-compound-refresh`.
3. `auto_babysit: false` — GitHub notify-first, `kater_pr_gate`, no `ce-babysit-pr` watch loops.
4. `work_engine_mode: off` — implement in the current harness. Cursor: Task Grok 4.6 / Composer 2.5. Pi: Laguna / north-mini (`~/.pi/agent/AGENTS.md`). Never copy `cursor-grok-*` into yaml. `harness: grok` is grok-cli. A `cross_model_peer` of `composer` or `cursor` farms `cursor-agent` — leave it unset so Pi cannot pick it up.
5. Browser verify: MCP `chefgroep-browser` (Lightpanda), not `ce-test-browser` Chrome.
6. Operator architecture SSOT stays `docs/` (`ARCHITECTURE.md`, `SECURITY.md`, `ROADMAP.md`).
7. Domain vocabulary: repo-root `CONCEPTS.md`.
8. Standing procedures: `/principle` → `principle-meta` (one hidden `principle-*`). Project overlay facts: `.cursor/skills/chefgroep-commander-compound-engineering`.

Portable skills: `compound-engineering-meta` + Commander satellite. Native Cursor plugin is Cursor-only fallback for checkouts **without** this directory.
