# Ideas backlog

- ~~Hoist `buildContentRegex` out of the per-file loop~~ tried; lost in noise.
- ~~Skip `realpath` on non-symlink children of an already-real directory~~ **Superseded for security:** it weakened allowlist enforcement. Keep validation before every descent/read.
- Bound concurrency on file reads (e.g. 8) instead of fully serial `await`. **Discarded** on this corpus.
- `literalSearch` `includes()` prefilter before split. **Kept.**
- Match on the full buffer with a line-number cursor instead of `split` + per-line `test` (hit files only). **Kept** (literal path).
- Skip likely-binary files via a NUL scan of the first 8KiB without `isbinaryfile`.
- `fs.readdir({ recursive: true })` then validate+read (may lose skip-dir short-circuit).
- Search-manager: stop wrapping every `realpath` in a 10s `withTimeout` (timer churn). Measure only after kernel wins; requires filesystem.ts or a search-specific validator.
- `opendir` + batched `dir.read` vs `readdir` with file types.
