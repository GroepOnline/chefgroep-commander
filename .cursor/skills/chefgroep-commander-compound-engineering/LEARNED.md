# Learned — chefgroep-commander-compound-engineering

- 2026-08-29 Joep: Pi must not pick up Cursor plugin, cursor-agent, or Task slugs.
- 2026-08-29: #31 merged; satellite/meta pointers and the global symlink target
  the checkout root resolved via `git rev-parse --show-toplevel` on the current
  device (see `docs/WORKSPACE.md`).
- 2026-08-30: notify-first merge procedure lives in `compound-engineering-meta`.
  `gh pr merge --auto` may merge immediately, so invoke it only after exact-head
  approval plus `merge-gate`; otherwise wait for notification. Never copy plugin
  cache into git; restore links with the CE relink procedure.
