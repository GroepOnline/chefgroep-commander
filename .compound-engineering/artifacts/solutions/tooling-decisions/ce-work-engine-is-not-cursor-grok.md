---
title: CE work engine grok is grok-cli, not Cursor Grok
date: 2026-08-29
category: tooling-decisions
module: compound-engineering
problem_type: tooling_decision
component: tooling
severity: high
applies_when:
  - stamping ChefGroep overlay yaml
  - enabling ce-work standing preferences
  - setting cross_model_peer
tags:
  - compound-engineering
  - work-engine
  - grok-cli
  - cursor-grok
---

# CE work engine grok is grok-cli, not Cursor Grok

## Context

Compound Engineering overlay keys look like they pick "Grok" the way Cursor chat does. They do not. Maximizing "Grok first" in tracked `config.yaml` by setting `work_engine_mode: prefer` with `harness: grok` would shell `ce-work` units to xAI grok-cli. That product needs its own subscription and binary. Cursor Grok 4.6 in this IDE is a different serving path (chat + Task slugs). The same name collision exists for `cross_model_peer: grok`.

## Guidance

Treat three Grok paths as distinct:

1. **In-session Cursor Grok** — this chat and Cursor Task (`cursor-grok-4.6-xhigh` / `cursor-grok-4.6-high-fast`). Dirigent workers. No CE yaml required.
2. **grok-cli** — yaml `harness: grok` and review peer `grok`. Native `grok` binary. ChefGroep does not have this subscription on laptop `joep`.
3. **grok-cursor** — `{ harness: cursor, model: cursor-grok-4.6-xhigh }` for `ce-work`, or an explicitly sanctioned `grok-cursor` review route. Still a detached `cursor-agent` process, not Task. Vendor grok-cursor default model is a 4.5-high slug; pin 4.6 if you ever enable it.

ChefGroep Commander tracked overlay keeps `work_engine_mode: off` and `cross_model_peer: composer`. Off means `ce-work` stays native/inline in the current session. Composer as CE peer is cursor-agent Composer if that optional adversarial pass actually starts; in-session independent review remains Task Grok, not this key.

`grok` alone never selects Grok-via-Cursor for the review peer.

## Why This Matters

A prefer-grok work engine on a checkout without grok-cli either fails preflight and falls back (with noise) or looks like "we use Grok" while billing a CLI you do not own. Cursor Grok Task workers keep working regardless. Mixing the names burns a setup pass and can leak the dead 4.5 grok-cursor default if someone enables the Cursor-intermediary route without a model pin.

## When to Apply

- Any overlay yaml that mentions grok, work_engine, or cross_model_peer.
- Before answering "can CE use Cursor models?" — yes, via `harness: cursor` / grok-cursor, not via `harness: grok`.
- When someone wants Compound "fully ChefGroep": stamp pulse name, babysit off, Signaal DESIGN, artifact root, engine off. Do not fork portable `ce-*` SKILL.md files.

## Examples

Standing farm off (Commander tracked config):

```yaml
work_engine_mode: off
cross_model_peer: composer
```

If a future checkout must farm through Cursor's agent CLI, not grok-cli:

```yaml
work_engine_mode: prefer
work_engine_preferences:
  - harness: cursor
    model: cursor-grok-4.6-xhigh
  - harness: cursor
    model: composer
```

Same-host Grok still collapses to native when the session already is that model. That is why engine off is the default here.

## Related

- Overlay README: `.compound-engineering/README.md`
- Tracked defaults: `.compound-engineering/config.yaml`
- Provenance guard: `tests/provenance/ce-overlay.test.mjs`
- Open overlay PR: GroepOnline/chefgroep-commander#31
