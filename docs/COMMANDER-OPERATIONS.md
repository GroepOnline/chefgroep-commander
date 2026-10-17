# Commander operations — source, CI, client and runtime verification

> **Operator runbook (2026-10-18).** This file describes checks and proof requirements; it is **not** a claim that any currently installed fleet or external client has passed them. For architecture, consult [Architecture](ARCHITECTURE.md), [Security](SECURITY.md), [Operating Model](OPERATING-MODEL.md), [Release](RELEASE.md) and [Migration](MIGRATION.md).

## 1. Resolve live ownership

Before writing anything resolve on the actual execution host:

```sh
hostname
pwd -P
git rev-parse --show-toplevel
git branch --show-current
git rev-parse HEAD
git remote -v
git status --short --branch
```

A checkout is not a daemon instance. On weg54 the root was observed at `/home/joep/Code/GroepOnline/chefgroep-commander` on 2026-10-18; another host may differ. Read [Workspace](WORKSPACE.md). Do not borrow runtime secrets or choose another device based on a name.

## 2. Minimal source validation (approved source/worktree)

```sh
npm run lint
npm run typecheck
npm run test:gateway
npm run test:targets
npm run test:app
npm run check:convergence
```

`npm test` covers the complete canonical Node+graph+video-wiki chain. `cargo test --workspace --locked`, `cargo fmt --all -- --check` and `cargo clippy --workspace --all-targets --locked -- -D warnings` belong on an approved native/CI host, never introduced as a new laptop daemon/build. Use `node scripts/local-verify.mjs tests/<suite>/<file>.test.mjs` for one exact test path when the repository's harness requires it.

Observe status codes, test counts and exact SHA. A compile/test pass is **source evidence only**.

## 3. GitHub PR acceptance

For each PR: resolve current number/head/ref and base, list changed files and security impact, read reviews/comments, and inspect named checks including merge-gate. For a failed check retrieve the actual failing job log, reproduce locally, patch the root cause plus regression, and commit to the **same live PR head** without overwriting concurrent changes. Refresh the head before a write; retest after.

Never turn a failed test green by weakening gates. `queued` is not `passed` and an action with no observed outcome is `unknown`. Do not merge against the repository's merge-authority ADR; follow the [PR operator](https://github.com/GroepOnline/chefgroep-skills/tree/main/chatgpt-skills/chefgroep-pr-operator) for the workflow.

## 4. Device and release evidence ladder

| Stage | What to inspect | Not sufficient |
| --- | --- | --- |
| Source | PR and exact commit tree/tests | Remote runtime assumption |
| CI | Required named check-runs and review on exact head | Prior green branch |
| Release | Tag, pinned tarball digest, native binary digest and provenance | GitHub release title |
| Installed | Installer artifact digest, resolved release path and manifest SHA | `current` symlink |
| Running | Live `/healthz.release` version+source_sha+commanderd_sha256, adapter health and real device response | Installed files alone |
| Cutover | Vendor stopped on authorized canary, first-party parity and executed rollback | Source-only compatibility |
| Product | Actual human browser/ChatGPT user flow plus denial/revoke | Mock screenshot or MCP discovery |

Resolve the actual device and approved endpoint from owning inventory. Do not invent a hostname, address, cookie, bearer, OAuth credential, resource/audience or live release SHA.

## 5. Client acceptance ladder

1. Verify HTTPS/TLS from the intended client network, then protected-resource metadata and 401 challenge.
2. Confirm exact OAuth issuer/resource/audience/JWKS, granted read vs execute scopes, expiration and explicit principal.
3. Initialize real Streamable HTTP MCP and inspect listed tools with a real authenticated call.
4. Select a named **enrolled device** and read-only workspace; run one bounded action with a real audit/result and no implicit target fallback.
5. In **ordinary ChatGPT web**, authorize the registered first-party Commander App and repeat discovery/inspect/bounded execution. Then revoke and verify subsequent effect denial.
6. Record app resource identity (not secrets), source/runtime digest, time and correlation ID. If step 5 is human-only and not executable with available tools, state that as remaining acceptance — not as proof.

See [ChatGPT App](CHATGPT-APP.md) and its canonical app-ID packaging tests.

## 6. Disposable public demonstration

The optional public demo is **not** a privileged client of the operator alpha. It has its own isolated principal, allowlisted executable/argv, resource budget, finite TTL and independent teardown. A public user must complete a real command and file-read with matching audit through an external browser; denial/expiry/owner isolation and provider cleanup must pass. [Public Demo Contract](PUBLIC-PRODUCT-DEMO-GRANT.md).

## 7. Failure / recovery rules

- Missing scope or invalid grant: deny before effect; keep a redacted audit decision.
- Connection timeout after effect dispatch: **unknown** until authoritative readback; never blindly replay or move to another host.
- Daemon failure: preserve terminal audit; classify live jobs `lost` unless a separate durable executor proves otherwise.
- File mutation conflict: fail on changed expected hash, preserve pre-image; guarded revert only when independently verified.
- Offline device: show `offline` vs `unreachable` vs `stale` vs `untrusted` separately; do not count as converged.
- Sandbox provider outage: surface unavailable; no fallback to ChefGroep personal server.
- Needed but unavailable authority: complete all read-only and reversible steps first; name exact remaining proof.

## 8. Productization handoff

The proposed product roadmap is [PRODUCT-DELIVERY.md](PRODUCT-DELIVERY.md) and the implementation tracker is [issue #217](https://github.com/GroepOnline/chefgroep-commander/issues/217). The vendor-off cutover is separately [#188](https://github.com/GroepOnline/chefgroep-commander/issues/188); ChatGPT web acceptance is [#55](https://github.com/GroepOnline/chefgroep-commander/issues/55). SPACE #214 and CUA Spaces #215 remain separate optional runtime experiments. Up-to-date truth belongs to actual GitHub heads and deployed devices.
