---
title: Generated agent-graph files conflict on every main merge — resolve by regenerating, not by editing
date: 2026-10-24
category: conventions
module: agent-graph
problem_type: convention
component: development_workflow
severity: medium
applies_when:
  - merging origin/main into a Commander PR branch shows CONFLICTING in docs/graph/agent-graph.* and wiki/*-Graph.md
  - a merge train touches multiple stale PR branches
  - rerere has recorded a resolution but the regenerated output is what matters
tags:
  - agent-graph
  - merge-conflict
  - generated-files
  - merge-train
  - graph-freshness
---

# Generated agent-graph files conflict on every main merge

`docs/graph/agent-graph.{html,json,dot}` and `wiki/{Agent,Code}-Graph.md` are
deterministic outputs of `node scripts/generate-agent-graph.mjs`. Any two
branches that changed source files diverge in these files, so every stale-PR
merge shows them as content conflicts. On 2026-10-24 the same four files were
the _only_ conflicts in PRs #215, #216, #223 and part of #225.

## Resolution protocol

1. `git merge origin/main` — let the generated files conflict.
2. `node scripts/generate-agent-graph.mjs` **after** resolving/staging all real
   conflicts: the input fingerprint is computed from the index, so generating
   while unmerged paths remain produces a drifted output.
3. `git add` all five outputs plus the resolved files.
4. `node scripts/generate-agent-graph.mjs --check` must print `GRAPH_CURRENT`.
5. Commit. The pre-commit hook regenerates and stages the known outputs again,
   which is a second safety net but not a substitute for the explicit check.

Never hand-pick a side of a generated-file conflict: the merged source tree is
the authority and only the generator knows the canonical result.

## Structural note

A custom `merge=union` or `merge=ours` gitattributes driver produces _wrong_
content (stale fingerprint, drift on `--check`). Regeneration on the merged
tree is the only correct resolution. `git rerere` helps repeat the staging
steps but does not replace the regen+check pair.
