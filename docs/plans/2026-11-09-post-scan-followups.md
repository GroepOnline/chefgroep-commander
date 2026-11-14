# Vervolgplannen — post code-scan (2026-11-09)

Bronnen: `docs/audit/code-scan-2026-11-09.md`, swarm-lane rapporten, fix-PR's #508–#519.
Elk item heeft een owning-layer suggestie + acceptatiecriterium.

## P0 — security/correctness (afmaken uit scan-batch)

- [ ] **deploy-ci-batch landen** (lane `632126c9`): export-state secret-patronen,
      runner-token argv→stdin, `sync-ce-portable-skills.sh` HEAD==PIN latch.
- [ ] **service-scope-seam landen** (lane `2f3cb27c`): `COMMANDER_TEST_ISOLATED` zonder
      fixture → exit 1 in plaats van gefabuleerde facts.
- [ ] **JT-03 pgid-recycle** (`jobs/src/supervisor.js:1437-1441`): scheid kill-autoriteit
      (`'exit'`, leader-gone) van lifecycle-recording (`'close'`); escalation-check moet
      op leader-exit testen, niet op stdio-close. Acceptatie: cancel van een job met
      setsid'd grandchild + geërfde pipes kan geen gerecyclede pgid raken.
- [ ] **FPP-M5–M8 files-hardening** (`files/src/`): git-spawn env-whitelist in
      `trackedCandidates` (parallel aan `workspace-guard.git`), `resolveSafe('.')`
      kind-bypass (EISDIR-test), leaf-TOCTOU (`O_NOFOLLOW`-variant), `SECRET_KEY_RE`
      uitbreiden met `AUTHORIZATION`/`CREDENTIALS`-patronen.
- [ ] **JT-mediums batch** (`jobs/`): cancel-state op mcp-compat-pad, `recordTask`
      `session_id:null` schema-validatie, `adopt()` budget-lease (#56-regressie),
      `CommanderdClient.request` timeout, idempotency-prune volgorde, lease TTL-refresh,
      LWW-file-stores, `wait=idle` timeout.
- [ ] **GA-03..06 gateway low-fixes**: remote-router response-cap + `redirect:'error'`,
      `mcpSessions` TTL, ingress `alias` validatie, `executeNodeCode` output-mode 0o600.

## P1 — design-debt (besluit nodig, geen quick fix)

- [ ] **Lexicale path-guards vs realpath** (`files/src/paths.js`, compat
      `validatePath`): besluit realpath-walk in files-engine óf expliciete
      "compat-allowlist is geen boundary"-documentatie + hardening-ADS. Owner: files.
- [ ] **Egress interceptie suite-breed** (`tests/egress/interceptor.mjs`): gate dekt
      nu alleen eigen test-proces; besluit `--import`-gebaseerde suite-interceptie of
      documenteer de werkelijke dekking. Owner: tests/egress.
- [ ] **mcp-compat donor-dormancy**: `tools/config.ts`/`config-manager.ts` missen
      imports en crashen bij eerste call — herstel de donor-tree óf retire expliciet
      met ADR; SSOT-gate (#515) dekt het veld-niveau al.
- [ ] **SPACE reconcileExpired**: geen productie-`verifyOwnership`; script blijft
      fail-closed tot ownership-proof ontworpen is (SPACE admission-voorwaarde).
- [ ] **Lifecycle-ownership op targets** (`space.mutate/destroy`, `daytona.destroy/fork`,
      `placement.release`): caller-supplied `disposable`/`owner_principal`/`holder_id`
      zonder server-side verify — ontwerp ownership-attestation vóór admission.

## P2 — release & documentatie (deze campagne)

- [ ] **Alle scan-fix + docs PR's mergen op merge-gate groen** (#508–#519 + lane-PR's).
- [ ] **GitHub wiki publiceren**: een-klik UI-stub (repo → Wiki → create first page) →
      `cd /tmp/cmdr-wiki && git push -u origin master` (61 pagina's). Daarna
      `wiki/` als mirror-marker of deprecated-pointer bijwerken.
- [ ] **Release cut** per `docs/RELEASE.md`: tag `v0.3.9+` op gemergde main-head,
      `COMMANDER_RELEASE_MCP_URL` ✓ aanwezig; trusted publisher dispatch vanaf main;
      artifacts + attestations + GHCR-image + rollback-target verifiëren.
- [ ] **Scan-lane rapporten bewaren**: `swarm-reports/` uit `scan-main` archiveren in
      `docs/audit/` of een evidence-artifact-map vóór worktree-cleanup.
- [ ] **Notion-sync Overleg**: basis-flow implementeren/documenteren
      (`https://developers.notion.com/prompts/setup`); `~/Overleg` → Notion pagina's.

## P3 — proces-learnings (preventie)

- [ ] **Admission-gate principe algemeen**: geen enkel gate-script mag van de PR-head
      draaien — uitbreiden tot een regel/ADR zodat toekomstige `.github/scripts/*`
      altijd base-pinned zijn (zie #516).
- [ ] **Self-mutating boundaries**: patroon `TOOL_EXCLUDED_CONFIG_KEYS` doorvoeren naar
      andere agent-zetbare config (policy surface, deploy env). Design-review.
- [ ] **Fail-open fixtures**: deploy/CI seams die env-flags aannemen vereisen standaard
      een expliciete fixture — patroon vastleggen in de repo-test-conventies.
- [ ] **Verouderde docs-claims**: droid-wiki-claims vs code (tests-glob, CI-lanes,
      release-pad) — de docs/wiki-laag is nu SSOT; voer de update-regel uit
      `docs/wiki/README.md` uit in toekomstige PR-checklists.
