# Concepts

Shared domain vocabulary for this project — entities, named processes, and status concepts with project-specific meaning. Seeded with core domain vocabulary, then accretes as ce-compound and ce-compound-refresh process learnings; direct edits are fine. Glossary only, not a spec or catch-all.

## Execution substrate

### commander-gateway

Stateless control-plane service: authenticate, resolve capabilities and device routes, enforce request policy, expose MCP/HTTP. It never owns shell or process state. It is the combo host of the serverless control graph.

### serverless graph

Runtime walk for a Commander request (`packages/graph`). Most nodes are serverless and idle at zero invocation cost. The only resident node is `commanderd`, and the walk hands off to it without starting it. The source agent graph is evidence, not this runtime.

### combo host

The gateway process runs the serverless spine and then performs the device handoff with its existing path. The Worker host runs only the spine.

### commanderd

Per-device daemon: PTY/jobs, filesystem, search, snapshots, local capability enforcement, audit persistence. Linux first. No Electron stack in the daemon.

### device_id

Stable identifier of one machine running commanderd. Durable sessions and jobs are always device-scoped; implicit default-host routing is forbidden.

### session

Device-bound interactive lifetime: PTY, cwd, env overlay, owner, TTL. A session does not move between devices.

### job

Process-group execution bound to one session/device, with output cursors, timeout, and mutation references. Identity is `device_id/session_id/job_id`.

### machine.run

Deterministic execution: wait for exit, regex, idle, or timeout, optionally streaming. One bounded command, not an agent loop.

### machine.task

Bounded autonomous execution: multiple internal run/read/edit/test iterations until an explicit completion condition, with wall-time, step, and capability limits.

### capability

Authorization unit (filesystem glob, process class, network egress, secret grant). Command-string denylists are UX, not the security boundary.

### merge-gate

Required CI job that fails closed unless the exact PR head satisfies Commander's technical merge policy. Substantive code/security review must cover that same commit OID. Combined commit-status rollups, GraphQL `reviewDecision` and overlay gate helpers do not substitute for this job's named check-run conclusion.

### exact-head latch

Merge-ready proof: required merge-gate SUCCESS and substantive code/security review covering the same PR-head commit OID, with no unresolved release-blocking defects. Droid review is sufficient; a separate GitHub APPROVE is required only when enforced by repository protection rules. Record the reviewed SHA, findings and validation rather than manufacturing independent approval. Both conjuncts must match today's head after rebase or a new push. Old tests, retargeted approvals or a review on another SHA do not satisfy the latch.

### coverage arena

N parallel candidates with **different** briefs and one shared quality rubric. Ship each SHIP case as its own PR. Do not pick one base or graft product code across cases. Coordinator-owned shared wiring (`package.json` lint/test glob) may be patched per branch, then that SHA is re-gated. See `.cursor/skills/chefgroep-arena/`.

### same-brief arena

N parallel attempts at **one** brief. Pick a base and graft losers into it. This is donor `/arena`. ChefGroep overlay uses it only when the artifact is singular and the shapes compete.

### file-ownership wall

Disjoint path set per baker in a coverage arena. Bakers do not edit another case, root `package.json` scripts, or `.husky/`. Crossing the wall is HOLD.

### SHA-scoped judge

An arena verdict binds the baker commit OID the judge was given. A later tip is a different SHA and needs a new gate. Distinct from the merge exact-head latch.

### unique-diff uniqueness

A branch is unique only when, on paths changed since merge-base with named `origin/main`, the two-dot diff still adds behavior `main` does not implement. Ahead-count and a non-empty three-dot patch after squash are not uniqueness. Class A means unique work to land, park, or hold-without-PR. Class B means leftover or superseded, including diffs that would only delete later `main`-owned lines. Class C means a recovery branch, labeled by name before any diff.

### linked worktree

A Git worktree whose `.git` file points at the product common directory. On Joep they live under `../.worktrees/chefgroep-commander/`, never nested inside the product checkout. Cloud isolation is sequential checkout of one pull-request head on the agent VM, not that sibling prefix.

### recovery branch

A preservation ref, usually under `recovery/`, holding historical patches and dirty trees. It is not current source authority. Do not rebase it onto `main` or overlay it as a tree. Delete only after hunk-by-hunk review, never because ahead-count looks stale.

### peeled commit

The commit object an annotated git tag points at. On a `git tag -a` push, GitHub's `GITHUB_SHA` is the tag object. Commander manifests, installer `--expected-sha`, and publish ancestor gates compare the peeled commit. Artifact upload/download names may still use the raw event SHA so the pair stays matched.

## CI and release

### failure class

A recurring CI failure identified by job and failing step (for example `quality` / agent graph freshness). A class seen twice needs a recorded solution and a local preflight check. `merge-gate` is the rollup and never a class itself.

### publication probe

Read-only workflow (`release-publication-probe.yml`) that checks the source version has a published immutable release artifact. The nightly schedule records a fully absent release and GHCR manifests as `missing` and exits 0; that is not a pass. A manual run, and any run that finds a release or image, fails closed on a mismatch, an untrusted attestation, or a missing digest.

### vendor-off canary

Live proof on one authorized device that Commander works with the vendor Desktop Commander stopped, its endpoints unreachable and a tested rollback (#188, CHE-199). Merged source, green CI or a published image do not substitute.

### output contract

The set of artifacts and signals a workflow must produce (for example binaries, checksums, attestation). A final job fails closed when any is missing. Introduced by the 2026-10-29 plan.

### agent-graph drift

Generated `docs/graph` outputs no longer match sources, agent config or workflows. CI rejects it; regenerate with `node scripts/generate-agent-graph.mjs`.

## Search

### search-core

Transitional Node content-search kernel used when native commanderd search is not selected. Not the long-term native Rust search.

### donor

Pinned Desktop Commander MCP snapshot used as reference implementation. Donor code is not the target architecture and does not auto-merge.

## Agent overlay

### work engine

Optional Compound Engineering standing preference that farms `ce-work` implementation units to a separate CLI process. Off means the current Cursor session authors the units (Task workers included). It is not the same mechanism as choosing a chat model.

### grok-cli

xAI's native Grok command-line harness. Compound Engineering keys named `grok` (work-engine harness or review peer) prefer this CLI. It does not consume Cursor Grok credits or Cursor model slugs.

### grok-cursor

Grok served through Cursor's agent CLI as an intermediary. Distinct from grok-cli and from in-session Cursor Task subagents. A `grok` peer or harness key does not select this route by itself. Pi never uses this route.

### stack procedure

One GitHub pull request is one exact-head evidence unit. Coupled work waits until the parent squash is on named `origin/main`, then the child unique head is rebuilt and both latch conjuncts are reminted. Owners stop at STACK-READY. The operator lands. This is a landing procedure, not the Cursor pstack plugin, not a vendored `pstack/` tree, and not Origin `gh stack`.

## Flagged ambiguities

_"Grok" in Compound Engineering yaml had been used as if it were Cursor chat Grok — harness and review-peer `grok` mean grok-cli; in-session Grok is Cursor Task; Grok through cursor-agent is grok-cursor; Pi Laguna is none of those. The native Cursor plugin is not Pi's CE fallback."_
