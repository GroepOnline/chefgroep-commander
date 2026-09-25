# CHE-199 Vendor-Off Canary Execution Plan

**Date:** 2026-09-17 (procedure); fleet placement corrected 2026-09-24  
**Target:** ARM64 `bc-scan-arm` (Commander 0.2.4 compatibility mode) and `bc-scan-2`  
**Context:** v0.2.3 canary/rollback was proven on Jan and AWS. Those hosts are not the execution target.

## Fleet placement (2026-09-24)

Jan is offline. `chef-platform-aws-01` is absent from live Tailscale and is not a fallback. `chef-control-az-01` is permanently retired and is not a target or a fallback. Where the 2026-09-17 notes below say Jan, run the procedure on `bc-scan-arm` or `bc-scan-2`. Do not SSH to Jan or `chef-platform-aws-01`.

## Current State Analysis

Historical as of 2026-09-17:

**What's Already Proven:**

- ✅ v0.2.3 deployment on Jan: working
- ✅ v0.2.3 deployment on AWS: working
- ✅ Actual rollback to v0.2.2: executed and verified
- ✅ Post-rollback canaries: passing
- ✅ Two-host authenticated probes: passing
- ✅ Fleet visibility system: operational

**What's Missing for CHE-199:**

- ❌ Vendor Desktop Commander stopped on `bc-scan-arm` or `bc-scan-2`
- ❌ Real ChatGPT app attachment (not just local tests)
- ❌ Vendor-off parity matrix evidence
- ❌ Machine-readable vendor-off evidence

## Execution Plan

### Phase 1: Preparation (Pre-Execution)

**1.1 Baseline Documentation**

```bash
# Document current state on Jan
# Collect current process tree
ps aux | grep -E "(desktopcommander|commanderd)" > /tmp/current-process-tree.txt
# Document current network connections
netstat -tlnp | grep -E "(18791|desktopcommander)" > /tmp/current-network.txt
# Document current service status
systemctl --user status chefgroep-commander.service > /tmp/current-commander-status.txt
systemctl status desktopcommander > /tmp/current-vendor-status.txt || true
```

**1.2 Backup Current Configuration**

```bash
# Backup Commander configuration
cp ~/.config/chefgroep-commander/env ~/.config/chefgroep-commander/env.backup.$(date +%Y%m%d)
# Backup vendor configuration (if exists)
cp ~/.config/desktopcommander/config.json ~/.config/desktopcommander/config.json.backup.$(date +%Y%m%d) || true
```

**1.3 Verify v0.2.3 Health**

```bash
# Verify Commander v0.2.3 is healthy
curl -fsS http://127.0.0.1:18791/healthz | jq '.'
# Verify release identity
curl -fsS http://127.0.0.1:18791/healthz.release | jq '.'
# Run doctor
bash deploy/linux/doctor.sh --require-native
```

### Phase 2: Vendor Stop (The Critical Action)

**2.1 Stop Vendor Desktop Commander**

```bash
# Stop vendor service
sudo systemctl stop desktopcommander
sudo systemctl disable desktopcommander

# Verify vendor stopped
ps aux | grep desktopcommander
# Should return nothing

netstat -tlnp | grep desktopcommander
# Should return nothing
```

**2.2 Document Vendor Stop**

```bash
# Document vendor stop time
echo "Vendor stopped at $(date -Iseconds)" > /tmp/vendor-stop-time.txt
# Document process state after stop
ps aux | grep -E "(desktopcommander|commanderd)" > /tmp/post-stop-process-tree.txt
```

**2.3 Fallback Plan**
If vendor stop fails:

- Use disposable preservation test from retirement workloads
- Document which workloads require preservation
- Proceed with vendor-off canary on preserved workloads only

### Phase 3: Vendor-Off Canary Execution

**3.1 ChatGPT App Attachment Test**

**Prerequisites:**

- ChatGPT Developer Mode access
- Alpha endpoint configured
- OAuth credentials available

**Test Procedure:**

```bash
# Test ChatGPT app canary
node scripts/chatgpt-app-canary.mjs \
  --url http://127.0.0.1:18791/mcp \
  --device-id dev_450b84a5ad2fba668a0b1b748dc67302 \
  --root /tmp/canary-workspace \
  --out docs/audit/2026-09-17-chatgpt-app-vendor-off-canary.json
```

**Manual ChatGPT Test:**

1. Open ChatGPT Developer Mode
2. Configure MCP connector to http://127.0.0.1:18791/mcp
3. Test `initialize` and `tools/list`
4. Request workspace inspection on /tmp/canary-workspace
5. Verify workspace card appears and refreshes
6. Request bounded file operation (read /tmp/test.txt)
7. Test denial for out-of-scope path
8. Document all results

**3.2 Vendor-Off Parity Matrix**

**Test Categories (focused):**

```bash
# Run vendor-off parity matrix
node scripts/canary-runtime-collector.mjs \
  --release-sha 2a1f05861e34a6b692ada9803fd4d93a0d207406 \
  --artifact-digest 7b21e63f9fe7dccf5860a05a217563198e3d19eb02135b58551997d311809213 \
  --native-digest 56e5419a27a66f6f3fd8de3b87a7bdcf79dffdf83d8bc0c3057015ab4d750084 \
  --activated-path ~/.local/share/chefgroep-commander/current \
  --device-id dev_450b84a5ad2fba668a0b1b748dc67302 \
  --runtime-config <canary-config-fingerprint> \
  --policy-capabilities <canary-policy-fingerprint> \
  --workspace /tmp/canary-workspace \
  --probe-file /tmp/canary-probe.txt \
  --http-url http://127.0.0.1:18791/mcp \
  --task-agent codex \
  --out docs/audit/2026-09-17-vendor-off-parity.json
```

**3.3 Network Verification**

```bash
# Monitor network during canary
sudo tcpdump -i any -w /tmp/vendor-off-network.pcap &
TCPDUMP_PID=$!

# Run canary tests
# (canary commands from above)

# Stop network capture
kill $TCPDUMP_PID

# Verify no vendor calls
grep -i "supabase\|desktopcommander.app\|vendor" /tmp/vendor-off-network.pcap
# Should return nothing
```

### Phase 4: Evidence Collection

**4.1 Generate Evidence Document**

```bash
# Generate comprehensive evidence
node scripts/generate-vendor-off-evidence.mjs \
  --chatgpt-canary docs/audit/2026-09-17-chatgpt-app-vendor-off-canary.json \
  --parity-matrix docs/audit/2026-09-17-vendor-off-parity.json \
  --network-capture /tmp/vendor-off-network.pcap \
  --process-tree /tmp/post-stop-process-tree.txt \
  --vendor-stop-time /tmp/vendor-stop-time.txt \
  --out docs/audit/2026-09-17-CHE-199-vendor-off-evidence.md
```

**4.2 Evidence Structure**

```json
{
  "execution_timestamp": "2026-09-17T...",
  "device_id": "dev_450b84a5ad2fba668a0b1b748dc67302",
  "vendor_stopped": true,
  "vendor_stop_time": "...",
  "commander_release": {
    "source_sha": "2a1f05861e34a6b692ada9803fd4d93a0d207406",
    "artifact_digest": "7b21e63f9fe7dccf5860a05a217563198e3d19eb02135b58551997d311809213",
    "native_digest": "56e5419a27a66f6f3fd8de3b87a7bdcf79dffdf83d8bc0c3057015ab4d750084"
  },
  "chatgpt_attachment": {
    "tested": true,
    "initialize": "pass",
    "tools_list": "pass",
    "workspace_inspect": "pass",
    "bounded_action": "pass",
    "denial_policy": "pass"
  },
  "parity_matrix": {
    "initialize": "pass",
    "file_operations": "pass",
    "machine_run": "pass",
    "machine_task": "pass",
    "session_continuity": "pass",
    "policy_enforcement": "pass",
    "health_checks": "pass"
  },
  "network_verification": {
    "vendor_calls_detected": 0,
    "unexpected_destinations": []
  },
  "rollback_proven": {
    "reference": "docs/audit/2026-09-14-v0.2.3-canary-and-rollback.md",
    "status": "proven"
  }
}
```

### Phase 5: Acceptance Verification

**5.1 CHE-199 Acceptance Checklist**

✅ **Vendor Desktop Commander gestopt**

- [ ] Vendor service gestopt op `bc-scan-arm` of `bc-scan-2`
- [ ] Geen vendor processen actief
- [ ] Geen vendor network calls

✅ **Echte ChatGPT attachment werkt**

- [ ] ChatGPT Developer Mode connector functioneert
- [ ] Workspace inspectie card werkt
- [ ] Bounded acties slagen
- [ ] Denial policies werken

✅ **Volledige replacement contract green**

- [ ] Alle parity matrix tests slagen
- [ ] Geen functionele regressies vs baseline
- [ ] Alle client types operational

✅ **Rollback reeds bewezen in v0.2.3**

- [ ] v0.2.3 rollback is daadwerkelijk uitgevoerd
- [ ] Post-rollback canaries zijn gepassed
- [ ] Rollback procedure is operationeel

✅ **Machine-readable evidence**

- [ ] Evidence artifacts gegenereerd
- [ ] Attached aan CHE-199 Linear issue
- [ ] Runtime fingerprints geregistreerd
- [ ] Test results structured en queryable

**5.2 Attach Evidence to Linear**

```bash
# Update CHE-199 Linear issue with evidence
gh issue update CHE-199 \
  --body "Vendor-off canary executed successfully. Evidence: docs/audit/2026-09-17-CHE-199-vendor-off-evidence.md"
```

## Risk Mitigation

**Risk 1: Vendor stop fails**

- Mitigation: Use disposable preservation test
- Fallback: Document protected workloads, proceed with partial vendor-off

**Risk 2: ChatGPT attachment fails**

- Mitigation: Test with local MCP client first
- Fallback: Focus on HTTP/stdio parity matrix, defer ChatGPT to later phase

**Risk 3: Parity matrix fails**

- Mitigation: Compare against v0.2.3 baseline (vendor running)
- Fallback: Investigate specific failures, fix before proceeding

**Risk 4: Network calls to vendor detected**

- Mitigation: Detailed network capture analysis
- Fallback: Identify source, fix configuration before proceeding

## Success Criteria

CHE-199 is complete when:

1. Vendor Desktop Commander is stopped on the execution host (`bc-scan-arm` or `bc-scan-2`)
2. Real ChatGPT app attachment is verified
3. Full vendor-off parity matrix passes
4. No vendor network calls detected
5. Machine-readable evidence is generated and attached
6. All acceptance criteria are satisfied

## Timeline Estimate

- Phase 1 (Preparation): 30 minutes
- Phase 2 (Vendor Stop): 15 minutes
- Phase 3 (Canary Execution): 1-2 hours
- Phase 4 (Evidence Collection): 30 minutes
- Phase 5 (Acceptance Verification): 30 minutes

**Total estimated time:** 2.5-3.5 hours

## Dependencies

**Required:**

- Access to `bc-scan-arm` or `bc-scan-2`
- ChatGPT Developer Mode access
- The installed Commander release on that host (0.2.4 compatibility mode on `bc-scan-arm`)
- Fleet SSH access for vendor stop

**Optional:**

- Cloudflare ingress for ChatGPT fallback
- OpenAI Secure MCP Tunnel configured

## Next Steps After CHE-199

Once CHE-199 is complete:

1. Update Linear CHE-199 status to Done
2. Begin CHE-200 fleet assignment configuration
3. Start staged fleet rollout on `bc-scan-arm` and `bc-scan-2`
4. Monitor Ring 1 for 24 hours
5. Proceed to Ring 2 (Small Batch) if stable
6. Complete fleet rollout per existing procedures
