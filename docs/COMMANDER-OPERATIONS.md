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

## 2.1 Local test-shell and temporary-space failures

A CLI test can fail due to its **caller environment**, even when no production code changed. Check the actual host before fixing source or disabling checks:

```sh
printf 'shell=%s tmpdir=%s\\n' "$SHELL" "${TMPDIR:-/tmp}"
df -h "${TMPDIR:-/tmp}"
```

On **weg54 on 2026-10-18**, the Desktop Commander remote agent inherited `SHELL=/usr/sbin/nologin`. Child-shell tests then returned "This account is currently not available." despite correct Commander behavior. Running the suite with an explicit approved shell (`SHELL=/bin/bash` where present) restored the expected execution tests.

On that same host, `/tmp` was a **2 GiB tmpfs already 100% full**, largely due to an actively referenced `/tmp/opencode/pr-graph` working dataset. Release-identity tests failed `ENOSPC` during fixture copies; deleting those active repositories would risk losing someone else's work. A private temporary directory on the host's disk restored the tests without touching `/tmp/opencode`:

```sh
mkdir -p "$HOME/.cache/commander-test-tmp"
chmod 700 "$HOME/.cache/commander-test-tmp"
SHELL=/bin/bash TMPDIR="$HOME/.cache/commander-test-tmp" npm run test:gateway
```

**Evidence:** PR #214 at `412bec7d3313351f5895364e99441482a32f9e74` passed **212/212 gateway tests** with the corrected shell and scratch path, after 210/212 passed with only the scratch-space error. These are dated environment observations, not an endorsement of hard-coding `weg54` paths or clearing shared temporary directories. Long-term remediation of `/tmp` capacity belongs to the owning host/operator, not a Commander source-test waiver.

## 3. GitHub PR acceptance

For each PR: resolve current number/head/ref and base, list changed files and security impact, read reviews/comments, and inspect named checks including merge-gate. For a failed check retrieve the actual failing job log, reproduce locally, patch the root cause plus regression, and commit to the **same live PR head** without overwriting concurrent changes. Refresh the head before a write; retest after.

Never turn a failed test green by weakening gates. `queued` is not `passed` and an action with no observed outcome is `unknown`. Do not merge against the repository's merge-authority ADR; follow the [PR operator](https://github.com/GroepOnline/chefgroep-skills/tree/main/chatgpt-skills/chefgroep-pr-operator) for the workflow.

## 4. Device and release evidence ladder

| Stage | What to inspect | Not sufficient |
| --- | --- | --- |
| Source | PR and exact commit tree/tests | Remote runtime assumption |
| CI | Required named check-runs and review on exact head | Prior green branch |
| Release | Tag, pinned tarball digest, native binary digest and provenance | GitHub release title |
| Isolated OCI smoke | Verified image digest, local native smoke and recorded platform | Deployment, enrolled device ownership or user OAuth |
| Installed | Installer artifact digest, resolved release path and manifest SHA | `current` symlink |
| Running | Live `/healthz.release` version+source_sha+commanderd_sha256, adapter health and real device response | Installed files alone |
| Cutover | Vendor stopped on authorized canary, first-party parity and executed rollback | Source-only compatibility |
| Product | Actual human browser/ChatGPT user flow plus denial/revoke | Mock screenshot or MCP discovery |

Resolve the actual device and approved endpoint from owning inventory. Do not invent a hostname, address, cookie, bearer, OAuth credential, resource/audience or live release SHA.

## 5. Client acceptance ladder

1. Verify HTTPS/TLS from the intended client network, then protected-resource metadata and 401 challenge.
2. Confirm exact issuer/resource/audience, JWKS signature validation or authenticated introspection, granted read vs execute scopes, expiration, and explicit principal.
3. Connect from the real authenticated client and inspect listed tools. Record the negotiated protocol; a legacy initialize test does not establish current-spec conformance.
4. Select a named enrolled device explicitly. Verify read-only inventory/workspace inspection and matching evidence without an implicit target or vendor fallback.
5. In ordinary ChatGPT web, authorize the first-party plugin and repeat discovery and inspection. Revoke and verify denial. Where the workspace and Commander policy both allow it, separately prove one bounded write with explicit approval, an audit receipt and cleanup.
6. Record UTC time, client/workspace type, exact source and image/native digest, resource identity, protocol version, action class, outcome and redacted audit category. Exclude credential values, authorization codes, raw transcripts and workspace contents. Mark inaccessible human-only steps as unverified.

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
