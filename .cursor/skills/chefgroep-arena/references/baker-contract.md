# Baker contract

Give every baker this contract plus its own brief and worktree path.

## Isolation

- Work only in the assigned worktree and path set.
- Do not edit another case's files, root `package.json` scripts, or `.husky/`.
- Do not open pull requests. Push the assigned branch (`git push -u origin <branch>`).
- Do not migrate fleet or restart Desktop Commander.

## Gates

Run the gates that apply to the owned paths. On Cloud/fleet the canonical
full gate is:

```bash
npm run lint
COMMANDER_TEST_ISOLATED=1 DESKTOP_COMMANDER_DISABLE_TELEMETRY=1 npm test
```

Focused iteration (does **not** replace the full gate):

```bash
node --test --test-reporter spec tests/<area>/<file>.test.mjs
```

`npm test -- <file>` appends `<file>` to the last `&&` command in the
`test` script (`check:convergence`). It does not narrow the glob.

Rust-owned slices also run `cargo test --workspace --locked`.

If `lint` does not `node --check` a new module, stop and tell the coordinator
instead of skipping. If new tests live outside the `package.json` `test` glob,
tell the coordinator. Never `--no-verify`. ADRs the baker writes stay
`Proposed` until PR review.

## Commit hygiene

After `npm test` or husky, restore generated `docs/audit/egress-scan.json`
to HEAD. Do not `git add -u`. Do not commit `node_modules`, secrets, or
full env dumps.

Include the `CHE-*` id in the commit subject when the brief has one.

## STATUS.md

Write `STATUS.md` at the worktree root with:

- branch name and HEAD SHA
- owned paths touched
- tests added and whether they are on the `npm test` glob
- lint gaps for the coordinator
- alternatives considered and rejected
- remaining risks

Do not treat STATUS as merge evidence.
