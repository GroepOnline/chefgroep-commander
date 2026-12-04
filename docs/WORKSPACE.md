# Workspace layout

## Canonical entry point

The only authoritative checkout root for an operation is the path returned by
`git rev-parse --show-toplevel` on the **current device**. Never infer the path
from another host or a dated migration note. Confirm `hostname`, `pwd -P`,
`git rev-parse --show-toplevel`, branch, HEAD and origin before mutations.

**Observed verbatim 2026-10-19 on `bc-edge-1`:** there is no `/home/joep`; the
only Commander checkout is a plain clone under `/home/ubuntu/Code/chefgroep-commander`
with no registered linked worktrees. This is on-device evidence only, not a rule
for the laptop or cloud/fleet checkouts: resolve `git rev-parse --show-toplevel`
on the current device before mutations. Never infer a checkout layout from
another host's snapshot, never nest a new Git repository inside a current Git
root, and never create compatibility symlinks to conceal the actual root.

**Dated 2026-10-14 workstation illustration:** a separate workstation review
showed `chefgroep-commander/repo/` as a Git root with registered sibling
worktrees. This illustrates that host-specific layouts may differ; it is no
longer an instruction to move or recreate the repository. Preserve existing
worktrees, never nest a new Git repository inside a current Git root, and
never create compatibility symlinks to conceal the actual root.

A linked worktree may have a `.git` file pointing at shared Git metadata.
Start from its resolved root, inspect `git status` and current branch, compare
against explicit `origin/main` and keep installed runtime ownership separate
from source checkout and task branches.

## Dev container

`.devcontainer/devcontainer.json` pins Node 22.22.1 and Rust 1.98.0 (the
`rust-toolchain.toml` channel) for Codespaces and fleet hosts with a container
runtime. It is not for the laptop `joep` lane, which runs no Docker. The
container explicitly uses the non-root `vscode` development user and forwards no
ports by default. Its dependency setup uses the npm lockfile without lifecycle
scripts. Developers who explicitly want local Git hooks can run `npm run prepare`
after reviewing the checkout. The base and feature references are not content-
pinned; record actual versions when comparing with CI. Do not mount the host
engine socket or pass registry/production credentials into the workspace. For
runtime validation use the separate [isolated image smoke](CONTAINERS.md).

## Runtime is separate from source

| Surface                                          | Owning location                                          |
| ------------------------------------------------ | -------------------------------------------------------- |
| Immutable installed releases and current pointer | `~/.local/share/chefgroep-commander/`                    |
| Configuration                                    | `${XDG_CONFIG_HOME:-~/.config}/chefgroep-commander/`     |
| Jobs, screenshots and persistent state           | `${XDG_STATE_HOME:-~/.local/state}/chefgroep-commander/` |
| Session-only sockets                             | `/run/user/<uid>/`                                       |

Moving source is not deployment. Never move runtime data into Git, copy secrets
into a worktree, or restart an artifact-owned service merely because source moved.
Joep's laptop is the operator/editor client. Rust/Zig builds and container
execution belong on an approved fleet/CI target; a failed fleet route does not
authorize falling back to a laptop build. Daytona remains a governed execution
provider, not a substitute GitHub merge queue or independent reviewer.

### Checkout-local tool data

Some operator shells redirect tool cache, temporary-directory and XDG state
variables to a checkout-local `runtime/` directory. On Joep's workstation this is
the behavior of `~/Code/.policy/project-runtime.sh`, not Commander provisioning.
The repository ignores `/runtime/` so these files cannot be staged accidentally
by a normal `git add`. Do not force-add them.

Treat its contents by ownership, not by the directory name:

| Path or category                           | Contents                                                     | Cleanup boundary                                                                                         |
| ------------------------------------------ | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- |
| `runtime/cache/`                           | Package downloads, compiled tool caches and browser binaries | Use the owning tool's supported cache maintenance; preserve caches in active use                         |
| `runtime/tmp/`                             | Temporary test, browser and agent workspaces                 | Check the owning process and recoverability first; temporary Git workspaces may contain uncommitted work |
| `runtime/state/`                           | State for tools started from that shell                      | Not a cache; do not delete or move as part of cache cleanup                                              |
| Canary, candidate and recovery directories | Release copies, workspaces and acceptance evidence           | Preserve until the owning workflow confirms they are no longer needed                                    |

Inspect sizes before cleanup. For example, from the checkout root:

```sh
du -sh runtime/cache runtime/tmp runtime/state
npm --cache "$PWD/runtime/cache/npm" cache verify
```

The npm command verifies and garbage-collects that cache; it does not authorize
deleting the surrounding runtime tree. Do not use broad `rm` or `git clean`
commands against it. Do not copy state, credentials or raw terminal output into
source or audit documents.

Shell-local XDG overrides do not establish where an installed service stores its
state. Inspect that service's declared environment and release identity before
any runtime operation; never infer them from the editor's current directory.

## Isolation and stack procedure

Joep isolates with registered linked worktrees under
`../worktrees/chefgroep-commander/` relative to the `repo/` Git root. That is
the recorded laptop convention in `AGENTS.md`, not a rule every host repeats.
`bc-edge-1` in 2026-10-19 has no linked worktrees at all; there, fresh session
checkouts serve as isolation. Do not nest linked worktrees inside the product checkout,
and do not recreate another host's path from this text: resolve the current
device layout and follow it. The dated
`../.worktrees/chefgroep-commander/` path belongs to the older 2026-10-18
consolidation-record layout below and is not the current convention on any host
this document has verified evidence for.

Cloud isolation is sequential checkout of one pull-request head on the agent VM,
not Joep’s sibling prefix. Do not add worktrees under `/workspace`. Restore
`docs/audit/egress-scan.json` before switching heads if the Node suite rewrote
it.

Stack procedure: one GitHub pull request is one exact-head evidence unit.
Owners stop at STACK-READY. The operator lands after the exact-head latch.
Tracked `.cursor/settings.json` stays Compound Engineering disabled and does not
list pstack. Isolation here does not vendor a `pstack/` tree and does not use
Origin `gh stack` as the merge queue.

Never `git worktree remove --force` a linked worktree whose dirty state is not
this agent's. See `docs/reviews/40-REVIEW.md`. Feature remotes prune only after
`scripts/classify-unique-refs.mjs` reports class B versus named `origin/main`.
Recovery refs stay until hunk-by-hunk review.

`ci-failure-ledger` is an operational data branch owned by
`.github/workflows/ci-failure-ledger.yml`. The census preserves it as class C
before comparing product history. Never stack it into a product PR, delete it
as a stale feature branch, or interpret its ahead count as missing source work.
The live evaluation checks special branch policies only for refs that still
exist; a retired historical feature is not itself a failed guard.

## Consolidation record — 2026-09-06

The old wrapper tracked only `.gitignore` and `AGENTS.md` and had no remote.
The product history was promoted intact from its `repo/` child. Its main was
fast-forwarded from `4aeeadf` to `96e3b29701adfdc68253e4bc20c776a9b5cbfd45`.
All nine linked worktrees were relocated with `git worktree move`; after the
common directory move, `git worktree repair` repaired their metadata links.

The old wrapper, its dirty instruction file, cache/runtime directory and archive
were retained in `../.archive/chefgroep-commander-wrapper-20260906`. A verified
`chefgroep-commander-pre-consolidation-20260906.bundle` preserves all pre-move refs.
Tracked diff hashes and untracked artifact hashes matched before/after relocation.
No branch or worktree was deleted, and no open PR was merged by this operation.

Historical issue-56 changes are superseded by the landed `Policy.lease()` design;
do not merge that older dirty patch over main. Most transport-hardening changes
are also landed. Preserve recovery branches until any residual hunks have been
reviewed individually; squash merges make ancestry alone insufficient evidence.
Open PR heads remain GitHub-owned and require their normal exact-head gates.

The installed portable CE skill link now targets this checkout's `.cursor/skills`
satellite. The Codex adapter remains a second-hop link through `~/.agents/skills`.
This 2026-09-06 consolidation record is preserved as **dated history**. Its
checkout and worktree paths are dated history; the top section now records the
newer verified host layouts recorded above. Do not relocate a checkout based
on either historical snapshot. Resolve the live Git root and registered worktrees
on each host before changes.

## Recovery

Preserve the current work before any rollback. The bundle restores Git refs, not
uncommitted files; those remain in the retained working trees. Reverse only the
recorded directory moves, then run `git worktree repair` from the restored common
repository and retarget the portable skill link. Never use reset/clean to make a
layout recovery appear clean. Runtime rollback is a separate artifact operation.
