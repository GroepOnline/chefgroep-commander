# Vendor Desktop Commander Replacement and Platform Rollout

**Status:** Updated - 2026-09-17 (na v0.2.3 canary/rollback success)  
**Dependencies:** CHE-196 (M4 Production Cutover), CHE-199 (Vendor-off Canary), CHE-200 (Staged Fleet Rollout)  
**Timeline:** 4-6 weeks sequential execution

## Executive Summary

This document defines the complete plan to replace vendor Desktop Commander with ChefGroep Commander across all platforms and clients. **v0.2.3 canary deployment and rollback are proven** - the critical path is now vendor-off execution and fleet rollout.

### Current State (2026-09-17)

**Completed:**

- ✅ Source M4 implementation (CHE-196 source gates green)
- ✅ v0.2.3 published with immutable artifacts
- ✅ Canary deployment on Jan and chef-platform-aws-01
- ✅ **Actual rollback proven** (executed, not just documented)
- ✅ Fleet visibility system implemented
- ✅ Alpha delivery contract defined
- ✅ Two-host authenticated probes working

**Outstanding Runtime Gates:**

- ❌ CHE-199: Vendor-off canary (echt vendor stoppen + ChatGPT attachment)
- ❌ CHE-200: Staged fleet rollout execution
- ❌ Echte ChatGPT app attachment (niet alleen local tests)
- ❌ Multi-platform activation (Cursor, Codex, Pi, Kater, ChefApp)

### Critical Path (Bijgewerkt)

1. **Week 1:** CHE-199 vendor-off canary (echt vendor stoppen)
2. **Week 2:** Echte ChatGPT app attachment
3. **Week 3-4:** CHE-200 staged fleet rollout
4. **Week 5:** Multi-platform activation
5. **Week 6:** Vendor retirement & cleanup

## Phase 1: Vendor-Off Canary (CHE-199) - CRITICAL PATH

**Context:** v0.2.3 canary/rollback is proven op Jan en AWS. Nu moet de echte vendor-off test uitgevoerd worden.

### 1.1 Canary Target Selectie

**Target:** Jan (dev_450b84a5ad2fba668a0b1b748dc67302) - al in gebruik voor v0.2.3 canary

**Rationale:**

- Jan is al geconfigureerd voor v0.2.3 canary
- Device identity en workflow zijn bekend
- Rollback procedure is bewezen op Jan
- Geschikt voor vendor-off test

### 1.2 Vendor Stop Procedure

**Status:** Vendor Desktop Commander is momenteel nog actief volgens inventory

**Procedure:**

```bash
# Op Jan
sudo systemctl stop desktopcommander
sudo systemctl disable desktopcommander
# Verifieer vendor gestopt
ps aux | grep desktopcommander  # Moet niets returnen
netstat -tlnp | grep desktopcommander  # Moet niets returnen
```

**Fallback:** Als vendor stop problemen geeft, gebruik disposable preservation test zoals beschreven in retirement workloads.

### 1.3 Echte ChatGPT Attachment Test

**Current State:** Local tests werken, maar echte ChatGPT app attachment is nog niet bewezen.

**Test Procedure:**

1. Configureer de geregistreerde private plugin in de beoogde ChatGPT-werkruimte (of een aantoonbaar ondersteunde bestaande legacy-koppeling) met het goedgekeurde alpha-endpoint; zie [ChatGPT App](CHATGPT-APP.md).
2. Test MCP `initialize` en `tools/list`
3. Voer bounded workspace actie uit (bijv. file read)
4. Verifieer workspace inspectie card werkt
5. Test denial voor out-of-scope paths
6. Document resultaat met evidence

**Evidence:**

```bash
# ChatGPT app canary
node scripts/chatgpt-app-canary.mjs \
  --url http://127.0.0.1:18791/mcp \
  --device-id dev_450b84a5ad2fba668a0b1b748dc67302 \
  --root /tmp/canary-workspace \
  --out docs/audit/chatgpt-app-canary-vendor-off.json
```

### 1.4 Parity Matrix (Vendor-Off)

Na vendor stop, herhaal canary tests met alleen Commander:

**Test Categories (versimpeld omdat v0.2.3 al bewezen is):**

- MCP initialize/tools/list
- File operations (read/write/edit/search)
- machine.run met wait modes
- machine.task lifecycle
- Session continuity
- Policy enforcement
- Health checks

**Command:**

```bash
node scripts/canary-runtime-collector.mjs \
  --release-sha 2a1f05861e34a6b692ada9803fd4d93a0d207406 \
  --artifact-digest 7b21e63f9fe7dccf5860a05a217563198e3d19eb02135b58551997d311809213 \
  --native-digest 56e5419a27a66f6f3fd8de3b87a7bdcf79dffdf83d8bc0c3057015ab4d750084 \
  --activated-path ~/.local/share/chefgroep-commander/current \
  --device-id dev_450b84a5ad2fba668a0b1b748dc67302 \
  --runtime-config <canary-config> \
  --policy-capabilities <canary-policy> \
  --workspace /tmp/canary-workspace \
  --probe-file /tmp/canary-probe.txt \
  --http-url http://127.0.0.1:18791/mcp \
  --task-agent codex \
  --out docs/audit/vendor-off-parity.json
```

### 1.5 CHE-199 Acceptance Criteria

CHE-199 is complete alleen als alle criteria zijn voldaan:

✅ **Vendor Desktop Commander gestopt**

- Vendor service gestopt op canary target
- Geen vendor processen actief
- Geen vendor network calls

✅ **Echte ChatGPT attachment werkt**

- De geregistreerde plugin werkt in de beoogde ChatGPT-werkruimte (inclusief toestemming, tool discovery, inspectie en intrekking)
- Workspace inspectie card werkt
- Bounded acties slagen
- Denial policies werken

✅ **Volledige replacement contract green**

- Alle parity matrix tests slagen met Commander
- Geen functionele regressies vs baseline
- Alle client types operational

✅ **Rollback reeds bewezen in v0.2.3**

- v0.2.3 rollback is al daadwerkelijk uitgevoerd
- Post-rollback canaries zijn al gepassed
- Rollback procedure is operationeel

✅ **Machine-readable evidence**

- Evidence artifacts gegenereerd en attached aan CHE-199
- Runtime fingerprints geregistreerd
- Test results structured en queryable

---

## Phase 2: Staged Fleet Rollout (CHE-200)

**Context:** Fleet visibility system is geïmplementeerd, assignment schema bestaat, inventory probe werkt.

### 2.1 Fleet Assignment Configuratie

**Current State:** `docs/fleet-assignment.schema.json` bestaat, assignment ledger is gereed.

**Procedure:**

1. Definieer ringen: canary → small-batch → remaining fleet
2. Configureer desired release per ring
3. Stel promotion gates in
4. Configureer rollback targets

**Config:**

```json
{
  "desired_release": {
    "source_sha": "2a1f05861e34a6b692ada9803fd4d93a0d207406",
    "artifact_digest": "7b21e63f9fe7dccf5860a05a217563198e3d19eb02135b58551997d311809213",
    "version": "0.2.3"
  },
  "rollback_target": "v0.2.2",
  "rings": {
    "canary": ["dev_450b84a5ad2fba668a0b1b748dc67302"],
    "small_batch": [],
    "remaining": []
  }
}
```

### 2.2 Inventory Collection

**Script:** `scripts/fleet-inventory.mjs` is reeds geïmplementeerd

**Command:**

```bash
node scripts/fleet-inventory.mjs \
  --assignment docs/fleet-assignment.json \
  --out docs/audit/fleet-inventory.json
```

**Output:**

- Per device: installed vs running vs desired identity
- Health status per device
- Drift detection
- Promotion blocking reasons

### 2.3 Staged Rollout Procedure

**Ring 1: Canary (1 device)**

- Target: Jan (al v0.2.3 canary)
- Gate: CHE-199 vendor-off acceptance
- Duration: 24 uur observatie

**Ring 2: Small Batch (2-3 devices)**

- Targets: Non-critical production hosts
- Gate: Canary ring stable + health checks
- Duration: 48-72 uur observatie

**Ring 3: Remaining Fleet**

- Targets: Alle remaining supported devices
- Gate: Small batch stable + drift detection clean
- Duration: Staggered rollout over 3-5 dagen

### 2.4 CHE-200 Acceptance Criteria

CHE-200 is complete alleen als:

✅ **Alle ringen converged**

- 100% devices op desired release
- Geen drift records
- Geen unhealthy devices

✅ **Health gates passing**

- Gateway health: 100%
- Daemon health: 100%
- Integration health: 100%

✅ **Promotion unblocked**

- `promotion_blocked: false`
- `converged: true`
- Geen blocking reasons

✅ **Vendor retirement ready**

- Alle devices op Commander
- Vendor processen gestopt
- Rollback procedure operationeel

---

## Phase 3: Multi-Platform Activation

**Context:** Alpha delivery contract is gedefinieerd, maar platform activation moet nog uitgevoerd.

### 3.1 Cursor/Codex Local Integration

**Current State:** stdio MCP compat werkt, configuratie voor `.cursor/mcp.json` bestaat.

**Required:**

- Per-project configuration templates
- Local testing verification
- Documentation updates

### 3.2 Kater Integration

**Current State:** Private gateway routing werkt, two-host authenticated tests slagen.

**Required:**

- Kater MCP adapter finalisatie
- Device routing integration
- Capability mapping documentation

### 3.3 ChefApp Mobile

**Current State:** Mobile-optimized client is designed, maar niet geïmplementeerd.

**Required:**

- Mobile HTTP client library
- Mobile auth flow
- Reduced capability set
- Visual control surface

### 3.4 Pi Mobile

**Current State:** Pi platform support is designed, maar niet geïmplementeerd.

**Required:**

- Pi-specific client
- Mobile auth integration
- Network optimization

---

## Phase 4: Vendor Retirement

**Context:** Retirement workloads analysis is gedaan, ancestor preservation is gedocumenteerd.

### 4.1 Vendor Process Stop

**Procedure:**

```bash
# Op alle fleet hosts
sudo systemctl stop desktopcommander
sudo systemctl disable desktopcommander
pkill -f desktopcommander
```

### 4.2 Configuration Cleanup

**Procedure:**

```bash
# Remove vendor configuration
sudo rm -rf /opt/desktopcommander
rm -rf ~/.config/desktopcommander
rm -rf ~/.local/share/desktopcommander
```

### 4.3 Final Verification

**Procedure:**

```bash
# Verify geen vendor processen
ps aux | grep -i desktopcommander
# Verify geen vendor network calls
netstat -tlnp | grep -i desktopcommander
# Verify Commander operational
bash deploy/linux/doctor.sh --require-native
```

---

## Timeline Summary (Geactualiseerd)

| Phase                         | Duration | Dependencies         | Output              |
| ----------------------------- | -------- | -------------------- | ------------------- |
| Phase 1: Vendor-Off Canary    | Week 1   | v0.2.3 canary proven | CHE-199 complete    |
| Phase 2: Staged Fleet Rollout | Week 2-3 | CHE-199 complete     | CHE-200 complete    |
| Phase 3: Multi-Platform       | Week 4-5 | CHE-200 complete     | Platforms activated |
| Phase 4: Vendor Retirement    | Week 6   | Platforms stable     | Vendor retired      |

## Critical Path

**De enige echte blokkade is CHE-199 vendor-off canary:**

1. Stop vendor Desktop Commander op Jan
2. Echte ChatGPT app attachment test
3. Verifieer volledige replacement contract
4. Documenteer evidence

**Alles hierna is implementatie werk met bestaande tooling:**

- CHE-200: inventory system werkt, assignment schema bestaat
- Multi-platform: templates bestaan, integratie is configuration
- Vendor retirement: procedures zijn gedocumenteerd

## Next Steps

**Direct Actie (nu):**

1. Voer vendor stop procedure uit op Jan
2. Test echte ChatGPT attachment
3. Run vendor-off parity matrix
4. Complete CHE-199 acceptance

**Vervolgstappen (na CHE-199):**

1. Configureer fleet assignment voor CHE-200
2. Start staged rollout
3. Activeer multi-platform integraties
4. Voer vendor retirement uit
