# Compound Engineering overlay (chefgroep-commander)

This directory is the **repo overlay**. When it exists, CE uses these files
instead of native Cursor plugin defaults.

| File | Role |
| --- | --- |
| `config.yaml` | Tracked. `docs_root`, ChefGroep pulse name, notify-first CI, Composer CE peer, work-engine off. |
| `config.local.yaml` | Gitignored. Copy from `config.local.example.yaml` then keep ChefGroep keys; never paste Spiral. |
| `config.local.example.yaml` | Upstream template. |
| `DESIGN.md` | Signaal tokens for `ce-explain` HTML. |
| `artifacts/` | CE plans, solutions, ideation, residuals. Not operator `docs/`. |

## Runtime (maximize)

1. Overlay present → portable `~/.agents/skills/ce-*` + `lfg` win over the native plugin (disabled in `.cursor/settings.json`).
2. Artifacts: `.compound-engineering/artifacts/` (`solutions/` with YAML `module` / `tags` / `problem_type`). Capture after a verified fix with `/ce-compound`. Refresh with `/ce-compound-refresh`.
3. `auto_babysit: false` — GitHub notify-first, `kater_pr_gate`, no `ce-babysit-pr` watch loops.
4. Implementation in this Cursor session: Grok 4.6 Task workers + Composer 2.5 for small fixes. `work_engine_mode` is off (no grok-cli). CE's `cross_model_peer: composer` is cursor-agent Composer if that pass runs; it is not Cursor chat Grok. `harness: grok` / peer `grok` always mean xAI grok-cli.
5. Browser verify: MCP `chefgroep-browser` (Lightpanda), not `ce-test-browser` Chrome.
6. Operator architecture SSOT stays `docs/` (`ARCHITECTURE.md`, `SECURITY.md`, `ROADMAP.md`).
7. Domain vocabulary: repo-root `CONCEPTS.md`.

Portable skills: `compound-engineering-meta`. Native plugin remains fallback for checkouts **without** this directory.
