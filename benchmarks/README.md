# Native commanderd baseline

Run this Linux `/proc` benchmark on a fleet/CI build host under the repository's native build rules. It rebuilds `commanderd` with `cargo build --locked --release` before measuring and records the binary digest, Rust version, host, Node version, and a fingerprint of the native source and harness. Keep automatic APM injection out of this command; the harness rejects nonempty `NODE_OPTIONS` or `LD_PRELOAD`.

```sh
DD_INSTRUMENT_SERVICE_WITH_APM=false NODE_OPTIONS= LD_PRELOAD= \
  npm run bench:commanderd -- --write benchmarks/commanderd-baseline.json
```

Use five complete pairs, alternating the order of the commanderd and Node arms. Both idle processes emit ready and settle for 200 ms before each one-second RSS/CPU window. CPU uses monotonic elapsed time and `/proc` clock ticks; zero ticks establishes a resolution bound, not zero CPU usage.

Cold `/bin/true` timings include fresh process startup for both runtimes. `commanderd run-json` also parses its request and persists its ledger; the Node arm calls `execFileSync`. These measurements do not isolate a hot execution path or compare equivalent feature work. Report raw medians/ranges with the host and binary identity, and do not infer an optimization from a different machine's baseline.

Each timed arm ends on process `close`, after stdout has drained. State-directory cleanup happens afterward. Idle processes close, with a bounded SIGKILL fallback, before another sample begins. A failed or partial run emits an inconclusive report and cannot replace the baseline. Successful writes replace the file atomically.

The normal Husky pre-commit gate reads Git's actual commit index. A changed native source, Cargo/toolchain config, harness, or baseline requires a complete report with a matching content fingerprint. Stage the source and its measured baseline together. The gate handles `git commit -a`, `--include`, `--only`, and pathspecs through Git itself. If formatting changes the measured harness during pre-commit, rerun the benchmark on that formatted source and stage the new report.

Changes to runtime reconciliation additionally require the verified source fingerprint in `.cursor/skills/verify-commanderd-reconcile/SKILL.md` once that verification skill is present. Run its documented checks on the same source tree. These gates replace editor-specific shell-command parsers; no ambient stop hook starts agents or benchmarks.
