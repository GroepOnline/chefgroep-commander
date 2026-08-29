---
title: Compound Engineering Overlay Alignment - Plan
type: feat
date: 2026-08-28
artifact_contract: ce-unified-plan/v1
artifact_readiness: implementation-ready
product_contract_source: ce-plan-bootstrap
execution: code
---

# Compound Engineering Overlay Alignment - Plan

## Goal Capsule

- **Objective:** Make this checkout a git-true Compound Engineering overlay: tracked portable defaults, gitignored vendor-example local config, discoverable account-wide skill precedence, and tests that prove local config and plugin cache cannot enter git.
- **Authority:** `compound-engineering-meta` plus `references/precedence.md` win over native Cursor plugin cache. Product SoT stays `README.md` then `docs/ARCHITECTURE.md` and siblings. This plan owns overlay metadata plus the AGENTS precedence pointer and workspace plugin-disable settings.
- **Stop conditions:** Stop if a change would mutate fleet Desktop Commander, add a Kater tool, vendor `~/.cursor/plugins/cache/**`, rewrite husky/pre-commit work, or set an invalid `docs_root`.
- **Execution profile:** Hand-stamp overlay files. After U1 and U2 land, run U3 and U4 as parallel worker handoffs with disjoint file lists. Do not run `apply-ce-overlay` (KTD3).
- **Tail ownership:** `ce-work` owns implementation. CI stays notify-first. `auto_babysit` is not a product gate.

## Product Contract

### Summary

The checkout looks overlay-active because `.compound-engineering/` exists, but only an untracked vendor `config.local.yaml` is present. Tracked `config.yaml` is missing, so `docs_root` is unset and CE writes to operator `docs/`. Local config is not gitignored, so a broad stage would commit it. This plan stamps the ChefFactory-shaped overlay contract without replacing the existing vendor-example local file.

Product Contract preservation: Product Contract unchanged (bootstrap; no upstream brainstorm).

### Problem Frame

Agents need a portable overlay that survives clones and worktrees. Humans need operator `docs/` to stay architecture SSOT. The current half-overlay satisfies neither.

### Requirements

**Overlay contract**

- R1. A fresh clone without `config.local.yaml` still activates the overlay and resolves `docs_root` from tracked `config.yaml` to `.compound-engineering/artifacts`.
- R2. Checkout-local `config.local.yaml` remains the vendor example, stays on disk if already present, and never enters git. `(session-settled: user-directed — chosen over committing it or replacing it with ChefGroep live keys: the existing file is the vendor example and must stay local)`
- R3. Tracked overlay includes `config.yaml`, `config.local.example.yaml`, overlay README, and artifacts README so `/ce-setup` health can see the example twin.

**Hygiene**

- R4. `.gitignore` ignores `.compound-engineering/*.local.yaml` and must not ignore the overlay directory itself.
- R5. No commit, stage, or git index may contain `config.local.yaml`, plugin-cache trees, or copied `ce-*` skill bodies. The working tree may keep the existing untracked vendor-example local file.

**Discoverability**

- R6. Agents reading this repo learn that overlay + `~/.agents/skills/ce-*` / `lfg` win while the overlay directory exists. After overlay removal, portable `ce-*` / `lfg` remain the account-wide path. Restoring the native Cursor plugin also requires reversing `.cursor/settings.json`.

**Verification and safety**

- R7. Automated tests prove tracked `docs_root`, ignore of local yaml, and absence of plugin-cache / skill-body copies in the tree.
- R8. Existing `joep12/setup-pre-commit` husky, lint-staged, and prettier files stay untouched.

### Actors

- A1. Implementing agent on this branch.
- A2. Agent on a fresh clone or worktree with no local yaml.

### Key Flows

- F1. Stamp overlay
  - **Trigger:** Implementation starts from this plan.
  - **Actors:** A1
  - **Steps:** Ignore local yaml; write tracked overlay; point AGENTS; add provenance tests.
  - **Outcome:** Overlay is git-true. Local yaml stays untracked.
  - **Covered by:** R1–R8
- F2. Clone resolve
  - **Trigger:** A2 opens a clone that has tracked overlay only.
  - **Actors:** A2
  - **Steps:** CE reads local (absent), then tracked `docs_root`.
  - **Outcome:** Artifacts land under `.compound-engineering/artifacts/`, not `docs/`.
  - **Covered by:** R1
- F3. Stage guard
  - **Trigger:** A1 stages overlay work.
  - **Actors:** A1
  - **Steps:** Ignore rules hide `.compound-engineering/*.local.yaml`. Tests fail if cache or skill bodies appear in git.
  - **Outcome:** Local config and vendor cache stay out of the commit.
  - **Covered by:** R2, R4, R5, R7

### Acceptance Examples

- AE1. Clone without local yaml
  - **Covers:** R1, F2
  - **Given:** Tracked `config.yaml` with `docs_root: .compound-engineering/artifacts` and no `config.local.yaml`.
  - **When:** CE resolves `docs_root`.
  - **Then:** Root is `.compound-engineering/artifacts` from the tracked layer.
- AE2. Local yaml unstaged
  - **Covers:** R2, R4, F3
  - **Given:** `.compound-engineering/config.local.yaml` exists as the vendor example.
  - **When:** `git check-ignore` is asked about that path.
  - **Then:** The path is ignored.
- AE3. No cache in tree
  - **Covers:** R5, R7
  - **Given:** The working tree after stamp.
  - **When:** Tests scan for plugin-cache paths and in-repo `ce-*` skill bodies.
  - **Then:** None are present.

### Success Criteria

- Tracked overlay matches ChefFactory file roles for `config.yaml`, example, READMEs, and ignore line.
- Operator `docs/` gains no new CE `plans/` / `solutions/` / `explainers/` trees from implementation.
- Husky/pre-commit files are byte-identical to the pre-implementation branch tip for those paths.

### Scope Boundaries

In scope: tracked overlay files, gitignore line, AGENTS pointer, Cursor plugin-disable settings, provenance tests, never-commit checks.

### Deferred for later

- Checkout-local ChefGroep live keys (`auto_babysit`, work-engine) in `config.local.yaml`.
- A `commander-compound-engineering` mesh satellite.
- Relink of `~/.agents/skills/ce-*` after a plugin hash change (account script, not this repo).
- Moving this bootstrap plan out of `docs/plans/` after `docs_root` is set.

### Outside this product's identity

- Fleet Desktop Commander mutation, new Kater tools, gateway/daemon work, UDO, copying plugin cache, Spiral/`/ce-setup` identity, HTML explainer restyle.

### Dependencies

- Account scripts and precedence live in `compound-engineering-meta`. Vendor example text comes from `ce-setup` `references/config-template.yaml` already present as the current local file.

---

## Planning Contract

### Key Technical Decisions

- KTD1. Tracked `docs_root` is `.compound-engineering/artifacts`. Operator `docs/` stays architecture SSOT. Unset `docs_root` would keep writing CE trees into `docs/`.
- KTD2. Keep the existing `config.local.yaml` as the vendor example and gitignore it. `(session-settled: user-directed — chosen over committing it or overwriting it with ChefGroep live keys: the file is the vendor example and must remain local)` Governs R2.
- KTD3. Hand-stamp tracked files. Do not run `apply-ce-overlay`. That script overwrites `config.local.yaml` and is not idempotent. Governs R2, R8.
- KTD4. Discoverability is an `AGENTS.md` overlay paragraph plus `.cursor/settings.json` plugin disable while the overlay exists. Do not add an in-repo `.agents/` skill tree or a new satellite in this PR. Governs R6.
- KTD5. Overlay tests live in `tests/provenance/` so existing `npm test` and CI `tests/provenance/*.test.mjs` pick them up without a new glob or husky edit. Governs R7, R8.
- KTD6. After U1 and U2, U3 and U4 run as parallel worker handoffs with disjoint files. Governs execution profile.

### High-Level Technical Design

```mermaid
flowchart TD
  local["config.local.yaml gitignored"]
  tracked["config.yaml tracked"]
  fallback["docs default"]
  artifacts[".compound-engineering/artifacts"]
  operator["operator docs/"]
  plugin["native Cursor plugin"]
  overlay["overlay directory present"]
  local -->|"active docs_root"| artifacts
  local -->|"absent or commented"| tracked
  tracked -->|"docs_root set"| artifacts
  tracked -->|"missing"| fallback
  fallback --> operator
  overlay -->|"yes"| local
  overlay -->|"no"| skills["account-wide ce-* / lfg"]
  settings["settings.json plugin disable"] -->|"overlay gone"| skills
  skills -.->|"only if settings reversed"| plugin
```

Resolution is local-first, then tracked, else `docs`. A set unusable `docs_root` fails closed. Overlay presence, not plugin disable, is the detect rule. Plugin disable is anti-double-load while the overlay exists.

### Assumptions

- Plugin disable in a new `.cursor/settings.json` is wanted anti-double-load, not a product UI surface. No `.cursor/mcp.json` is created.
- Vendor `config.local.example.yaml` is the tracked twin of the current local file, copied from `ce-setup` `references/config-template.yaml` without rewriting ChefGroep voice into it.
- Leaving live work-engine and babysit keys commented in local yaml is acceptable. Clones then use skill defaults until an operator fills local keys.
- This plan file may remain under `docs/plans/` as bootstrap evidence. Implementation does not relocate it.

### Sequencing

U1 then U2. Then U3 parallel with U4.

### Sources and Research

- ChefFactory `.compound-engineering/config.yaml` and README (file roles).
- `compound-engineering-meta` `references/precedence.md`, `scripts/apply-ce-overlay` (what not to run), `LEARNED.md`.
- Repo: `.gitignore` (no CE rules today), `AGENTS.md` (no overlay pointer), `package.json` `test` globs, `.github/workflows/ci.yml` provenance step, `tests/provenance/pin.test.mjs` (file-read assert pattern).
- External research skipped. ChefFactory plus the stamp script already define the pattern.

---

## Implementation Units

### U1. Gitignore overlay locals

- **Goal:** Local yaml cannot be staged. The overlay directory itself stays trackable.
- **Requirements:** R4, R5, R8. KTD2.
- **Dependencies:** none
- **Files:** `.gitignore`
- **Approach:**
  1. Append the ChefFactory ignore comment plus `.compound-engineering/*.local.yaml`.
  2. Do not add `.compound-engineering/` or `.compound-engineering`.
  3. Leave husky and lint-staged files untouched.
- **Patterns to follow:** ChefFactory ignore line. `apply-ce-overlay` `ensure_gitignore` strip list.
- **Test scenarios:** Covered by U4 AE2-style ignore assert. This unit has no new test file.
- **Verification:** `git check-ignore` reports `.compound-engineering/config.local.yaml` as ignored. `git check-ignore` does not ignore `.compound-engineering/config.yaml`.

### U2. Tracked overlay files

- **Goal:** Every clone gets portable `docs_root` and overlay docs without a local yaml.
- **Requirements:** R1, R3. KTD1, KTD3.
- **Dependencies:** U1
- **Files:** `.compound-engineering/config.yaml`, `.compound-engineering/config.local.example.yaml`, `.compound-engineering/README.md`, `.compound-engineering/artifacts/README.md`
- **Approach:**
  1. Write tracked `config.yaml` from `compound-engineering-meta` `scripts/apply-ce-overlay` `write_files` (generic headers, `docs_root: .compound-engineering/artifacts`). Do not copy ChefFactory product name or its satellite pointer.
  2. Copy the vendor template to `config.local.example.yaml`. Do not overwrite the existing `config.local.yaml`.
  3. Write overlay and artifacts READMEs from that same `write_files` shape, using this repo name. Say operator `docs/` is not the CE root.
  4. Do not vendor plugin cache or skill bodies.
- **Execution note:** Prefer smoke of file roles and a parsed `docs_root` key over inventing a CE runtime.
- **Patterns to follow:** `apply-ce-overlay` `write_files` for tracked file bodies. ChefFactory README only as the file-role table, not as a verbatim copy.
- **Test scenarios:** Covered by U4.
- **Verification:** Tracked files exist. Existing `config.local.yaml` is still the vendor example and still untracked.

### U3. Portable precedence discoverability

- **Goal:** Agents find overlay precedence without scanning plugin cache.
- **Requirements:** R6. KTD4.
- **Dependencies:** U2
- **Files:** `AGENTS.md`, `.cursor/settings.json`
- **Approach:**
  1. Append the `apply-ce-overlay` AGENTS snippet if the overlay sentence is absent. Do not rewrite the product SoT list.
  2. Create `.cursor/settings.json` with `plugins.compound-engineering.enabled` false. Do not add MCP or secret files.
- **Patterns to follow:** `apply-ce-overlay` `append_agents` and `merge_settings`.
- **Test scenarios:**
  - Happy path: `AGENTS.md` contains the overlay pointer and still lists `README.md` then `docs/ARCHITECTURE.md` as SoT.
  - Edge: `.cursor/settings.json` disables only the compound-engineering plugin and contains no tokens.
- **Verification:** Grep shows overlay pointer. Settings JSON parses and disables the plugin.

### U4. Overlay provenance tests

- **Goal:** CI proves tracked `docs_root`, ignored local yaml, and no cache/skill-body copies.
- **Requirements:** R5, R7. KTD5.
- **Dependencies:** U1, U2
- **Files:** `tests/provenance/ce-overlay.test.mjs`
- **Approach:**
  1. Follow `tests/provenance/pin.test.mjs`: `node:test`, repo-root file reads, strict asserts.
  2. Parse tracked `config.yaml` as YAML and assert the `docs_root` key equals `.compound-engineering/artifacts`. A commented line does not count.
  3. Assert `config.local.example.yaml` exists.
  4. Assert `git check-ignore` succeeds for `.compound-engineering/config.local.yaml`.
  5. Assert the working tree has no `plugins/cache` path and no in-repo non-symlink `ce-*/SKILL.md` skill bodies, and that git index/commit would not contain those or `config.local.yaml`.
  6. Do not edit `package.json` or `ci.yml` unless a file cannot live under `tests/provenance/`.
- **Execution note:** U4 is test-only. If U2 files are missing, fail the asserts and wait. Do not write overlay files from this unit.
- **Patterns to follow:** `tests/provenance/pin.test.mjs`.
- **Test scenarios:**
  - Happy path: parsed `docs_root` key equals `.compound-engineering/artifacts`.
  - Happy path: example yaml exists at `.compound-engineering/config.local.example.yaml`.
  - Happy path: `git check-ignore -q .compound-engineering/config.local.yaml` exits 0.
  - Error path: a committed or tracked `config.local.yaml` fails the ignore assert.
  - Integration: no path under the repo matches `**/.cursor/plugins/cache/**` or a copied `ce-*/SKILL.md` that is a regular file in-repo, and those paths are not in the git index.
- **Verification:** `npm run test:provenance` passes and includes the new file.

---

## Verification Contract

| Gate             | Command / check                                                                                               | Applies                                                |
| ---------------- | ------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Provenance       | `npm run test:provenance`                                                                                     | U4; also runs inside `npm test` and CI provenance step |
| Ignore           | `git check-ignore -q .compound-engineering/config.local.yaml`                                                 | U1, R2                                                 |
| Trackable config | `git check-ignore` does not hide `.compound-engineering/config.yaml`                                          | U1, R4                                                 |
| Status           | Index and commit must not list `config.local.yaml` as a tracked add. Untracked local yaml may remain on disk. | R2, R5                                                 |
| Branch preserve  | Husky and lint-staged paths unchanged vs current branch tip                                                   | R8                                                     |
| Optional health  | `/ce-setup` or `ce-setup` `check-health` reports root from `config.yaml`                                      | smoke, not CI-required                                 |

Do not run cargo or laptop Rust builds. Do not dirty `docs/audit/egress-scan.json`.

---

## Definition of Done

**Global**

- Overlay is git-true: tracked `config.yaml` + example + READMEs, ignored local yaml, AGENTS pointer, plugin disable.
- Tests in `tests/provenance/ce-overlay.test.mjs` pass via `npm run test:provenance`.
- No plugin cache, no `ce-*` skill bodies, and no `config.local.yaml` in the commit. Untracked vendor-example local yaml may remain on disk.
- Pre-commit/husky files unchanged.
- The shipped diff contains only overlay-related paths named in U1–U4.

**Per unit**

- U1: ignore line present; overlay dir not ignored.
- U2: tracked files match KTD1 roles; existing local yaml untouched.
- U3: AGENTS pointer and plugin-disable settings present.
- U4: provenance tests cover AE1–AE3.

---

## System-Wide Impact

Agents become first-class consumers of a portable overlay. Humans keep `docs/` as architecture SSOT. No Commander protocol, MCP, or Kater surface changes. New `.cursor/settings.json` is workspace hygiene only.

---

## Risks and Dependencies

- Blind `apply-ce-overlay` would overwrite the vendor-example local file. Mitigation: KTD3 hand-stamp.
- Broad `git add` before U1 would commit local yaml. Mitigation: U1 first.
- Commented local keys mean clones get vendor skill defaults (`auto_babysit` default true). Mitigation: deferred local-key fill; shipping still notify-first by ChefGroep standing rules.
- Prettier via lint-staged will reformat staged yaml. Accept formatting on overlay yaml only.
