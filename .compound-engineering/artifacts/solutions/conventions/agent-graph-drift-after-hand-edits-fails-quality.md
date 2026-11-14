---
title: Agent-graph drifts after hand-edited source commits — regenerate in the same commit, not after CI fails
date: 2026-11-04
category: conventions
module: agent-graph
problem_type: ci-failure
component: development_workflow
severity: medium
applies_when:
  - the quality job fails on "Agent graph source freshness" after pushing source/agent-config/workflow edits
  - a commit touched files the graph generator reads but did not regen its outputs
  - the same class already burned a full CI cycle once in the same PR
tags:
  - agent-graph
  - ci-failure
  - generated-files
  - preflight
---

# Agent-graph drift after hand edits fails the quality job

`wiki/Agent-Graph.md`, `wiki/Code-Graph.md` and `docs/graph/agent-graph.*` are
deterministic outputs. On 2026-11-04 two separate pushes on PR #286
(`b1c35c8`, `c605d01`) each failed the `quality` job with
"Agent graph source freshness is stale" because the source edit landed without
regenerating the outputs in the same commit. Each failure cost a full CI cycle
(~20 min) plus a CodeRabbit re-review trigger. The pre-commit hook regenerates
and stages *known* outputs but is not a substitute for an explicit regen
before push — it did not prevent either failure.

## Protocol

After **any** edit to source, agent config, skills or workflow files — not just
rebases and merges:

1. `node scripts/generate-agent-graph.mjs` (before committing, or amend).
2. `node scripts/generate-agent-graph.mjs --check` must print `GRAPH_CURRENT`.
3. `node scripts/check-version-sync.mjs` and `npm run lint` — the other two
   local preflights that fail most.
4. Stage the regenerated outputs **in the same commit** as the source edit so
   every pushed head is graph-clean.

A drift fix-up commit (`ac3a6ef`, `2212840`) is always pure regen output — if a
push contains only regenerated files, the previous commit was the defect.

## Recurrence rule (AGENTS.md)

Same CI job + same failing step twice = a recurring failure class. This file is
the recorded solution; the durable fix is folding regen+check into the local
preflight path used before every push (candidate: a reviewed `pre-push` hook).
