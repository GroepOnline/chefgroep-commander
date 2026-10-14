# Workspace layout

## Canonical entry point

The Git root is the directory returned by `git rev-parse --show-toplevel`, not the
outer folder containing a checkout. The 2026-10-14 worktree review records this
current placement on Joep's workstation:

```text
Code/GroepOnline/
  chefgroep-commander/
    repo/                            product Git root; open this directory
    worktrees/chefgroep-commander/  registered linked worktrees beside repo/
  .archive/                         historical preservation and recovery material
```

On Joep's machine the prefix is `/home/joep`. Cloud/fleet checkouts may use a
different prefix; scripts must derive the root instead of hardcoding that path.
A linked worktree normally has a `.git` file pointing to shared metadata. That
is valid Git behavior; it is not a reason to create a second wrapper repository.

`repo/` above is the **existing product checkout**, not a place to create another
nested clone. Do not nest linked worktrees inside that Git root, create a wrapper
Git repository, or use a recursive `repo -> .` compatibility symlink. Start
from the resolved Git root, inspect `git status` and the current branch, and explicitly
name `origin/main` when comparing or fast-forwarding. A task branch is not main,
and a source checkout is not the installed version.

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

| Path or category | Contents | Cleanup boundary |
| --- | --- | --- |
| `runtime/cache/` | Package downloads, compiled tool caches and browser binaries | Use the owning tool's supported cache maintenance; preserve caches in active use |
| `runtime/tmp/` | Temporary test, browser and agent workspaces | Check the owning process and recoverability first; temporary Git workspaces may contain uncommitted work |
| `runtime/state/` | State for tools started from that shell | Not a cache; do not delete or move as part of cache cleanup |
| Canary, candidate and recovery directories | Release copies, workspaces and acceptance evidence | Preserve until the owning workflow confirms they are no longer needed |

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
`../worktrees/chefgroep-commander/` relative to the `repo/` Git root.
Do not nest linked worktrees inside the product checkout. The historical
`../.worktrees/chefgroep-commander/` path belongs to the older layout described
below and is not the current worktree path. Generic skill defaults do not
override the recorded placement.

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
checkout and worktree paths were superseded by the 2026-10-14 layout described
at the top of this document. Do not reverse that newer placement just because
older `LEARNED.md` notes or this historical migration mention different paths.

## Recovery

Preserve the current work before any rollback. The bundle restores Git refs, not
uncommitted files; those remain in the retained working trees. Reverse only the
recorded directory moves, then run `git worktree repair` from the restored common
repository and retarget the portable skill link. Never use reset/clean to make a
layout recovery appear clean. Runtime rollback is a separate artifact operation.
