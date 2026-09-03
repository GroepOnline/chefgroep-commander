---
title: CE work engine grok is grok-cli, not Cursor Grok
date: 2026-08-29
last_updated: 2026-09-02
category: tooling-decisions
module: compound-engineering
problem_type: tooling_decision
component: tooling
severity: high
applies_when:
  - stamping ChefGroep overlay yaml
  - enabling ce-work standing preferences
  - setting cross_model_peer
  - opening this repo in Pi
tags:
  - compound-engineering
  - work-engine
  - grok-cli
  - cursor-grok
  - pi
---

# CE work engine grok is grok-cli, not Cursor Grok

## Context

Compound Engineering overlay keys look like they pick "Grok" the way Cursor chat does. They do not. Maximizing "Grok first" in tracked `config.yaml` by setting `work_engine_mode: prefer` with `harness: grok` would shell `ce-work` units to xAI grok-cli. That product needs its own subscription and binary. Cursor Grok 4.6 in Cursor is a different serving path (chat + Task slugs). The same name collision exists for `cross_model_peer: grok`. Putting Cursor farm keys (`cross_model_peer: composer`, `cursor-grok-*`) in tracked yaml makes Pi spawn `cursor-agent` or invent Task slugs it cannot serve.

## Guidance

Treat four Grok/implement paths as distinct:

1. **In-session Cursor Grok** — Cursor chat and Cursor Task. Dirigent workers inherit the parent session or use a **listed** Task slug. The picker rejects `cursor-grok-4.6-xhigh`; do not put that string in yaml or Task `model`. No CE yaml required. Pi does not have these slugs.
2. **In-session Pi** — Laguna / north-mini from `~/.pi/agent/AGENTS.md` and `models.json`. Overlay present; engine off; no `cursor-agent`.
3. **grok-cli** — yaml `harness: grok` and review peer `grok`. Native `grok` binary. ChefGroep does not have this subscription on laptop `joep`.
4. **grok-cursor** — `{ harness: cursor }` for `ce-work` with a listed Cursor model, or an explicitly sanctioned `grok-cursor` review route. Detached `cursor-agent`, not Task, not Pi. Do not copy Cursor Task slugs into tracked yaml. Pin the live Cursor model only from a Cursor session.

ChefGroep Commander tracked overlay keeps `work_engine_mode: off` and does **not** set `cross_model_peer`. CE review reads that peer key from `config.local.yaml` only; leave it unset so Pi cannot farm cursor-agent. Cursor may name a composer peer in conversation. The native Cursor plugin is Cursor-only fallback when the overlay directory is absent — Pi never enables it.

`grok` alone never selects Grok-via-Cursor for the review peer.

## Why This Matters

A prefer-grok work engine on a checkout without grok-cli either fails preflight and falls back (with noise) or looks like "we use Grok" while billing a CLI you do not own. A composer/cursor peer or `cursor-grok-*` in tracked yaml leaks Cursor's farm into Pi. Mixing the names also leaks the dead 4.5 grok-cursor default if someone enables the Cursor-intermediary route without a model pin.

## When to Apply

- Any overlay yaml that mentions grok, work_engine, or cross_model_peer.
- Before answering "can CE use Cursor models?" — yes, via `harness: cursor` / grok-cursor, not via `harness: grok`, and only from Cursor.
- When Joep is in Pi on this repo: portable `ce-*` from `~/.agents/skills`, Pi model lanes, engine off. Never `.cursor/settings.json`, never Task slugs.
- When someone wants Compound "fully ChefGroep": stamp pulse name, babysit off, Signaal DESIGN, artifact root, engine off, CLI-portable tracked yaml. Do not fork portable `ce-*` SKILL.md files.

## Examples

Standing farm off (Commander tracked config, all CLIs):

```yaml
work_engine_mode: off
```

Cursor-only farm through cursor-agent (do not commit this; do not leave it in a Pi checkout's `config.local.yaml`):

```yaml
work_engine_mode: prefer
work_engine_preferences:
  - harness: cursor
  - harness: cursor
    model: composer
```

Same-host Grok still collapses to native when the Cursor session already is that model. That is why engine off is the default here.

## Related

- Overlay README: `.compound-engineering/README.md`
- Tracked defaults: `.compound-engineering/config.yaml`
- Provenance guard: `tests/provenance/ce-overlay.test.mjs`
- Overlay PR: GroepOnline/chefgroep-commander#31 — merged 2026-08-29; the overlay-config guard it carried is now on `main`
