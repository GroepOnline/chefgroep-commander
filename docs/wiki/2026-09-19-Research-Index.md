# Chef Commander: audited DeepWiki, 19 September 2026

> **Dated snapshot.** Preserved as historical research evidence. The consolidated [Home](Home.md) and reference pages reflect `main@1f75f588` / v0.3.9; nothing here is current fleet status.

**Authority:** private repository `GroepOnline/chefgroep-commander`, immutable baseline `main@221e360ae77a62e6a8cb512041564a171dea8745` (17 September 2026). Research observations: 19 September 2026, Europe/Amsterdam. This is a forensic research snapshot, not a deployment or a release approval.

This edition distinguishes **source**, **released artifact**, **installed artifact**, **running process**, **actual end-user acceptance**, and **plan**. It does not claim all of those agree. `main` and GitHub establish current committed source; actual devices establish current runtime; issue acceptance remains independent. All assertions here name their provenance and date. Never substitute an issue's historical completion for its current status.

## Live-from-source graph extension

The [agent, tool and CI map](../../wiki/Agent-Graph.md), [dependency map](../../wiki/Code-Graph.md), and [interactive offline explorer](../graph/agent-graph.html) are generated from tracked source and configuration. The graph refresh workflow opens review PRs on drift, while PR CI rejects stale outputs. The 19 September provenance and fleet observations below remain historical evidence, not auto-updated live fleet facts.

## Read the full research in this order

1. [Current truth, release and live fleet](2026-09-19-Current-State.md): dates, exact SHAs, tests and blockers.
2. [Architecture and code atlas](2026-09-19-Architecture-Atlas.md): every first-party package/crate and request path.
3. [Desktop Commander code provenance](2026-09-19-Code-Provenance.md): quantified donor code, file inventory, limitations, licensing and reproduction.
4. [Execution, trust and security](2026-09-19-Execution-and-Security.md): requests, state, capabilities, remote, audit, failure modes.
5. [Operations and decisions](2026-09-19-Operations-and-Roadmap.md): exact cutover acceptance and separating releases/rollout from plans.
6. [Evidence ledger and open questions](2026-09-19-Evidence-Ledger.md): proof map, contradictions, reproducibility and gaps.

**Machine-readable appendix:** [`docs/audit/2026-09-19-provenance-forensics.json`](../audit/2026-09-19-provenance-forensics.json) contains one record per 152 runtime source files with matching donor path, identical block positions, copy counts and similarity. [`scripts/provenance-forensics.py`](../../scripts/provenance-forensics.py) reproduces the comparison offline against the pinned vendor snapshot.

## Four distinct meanings of 'Desktop Commander code'

- Frozen donor: `vendor/upstream-desktop-commander/`, exact reference source and required notices; **not** itself proof of executed production code.
- Derived transitional compatibility code: `packages/mcp-compat/src/`, large actual unchanged upstream blocks; **source-only TS**, not the first-party gateway's execution authority.
- New Commander modules: `packages/{gateway,protocol,policy,jobs,files,execution,targets,...}` and `crates/{commanderd,protocol}`; no long identical donor blocks found by this scanner outside `mcp-compat`.
- External vendor Desktop Commander installations on hosts: separate processes/services running the upstream product, not files in the Commander repository. Both Jan and AWS still have vendor processes as observed 19 September.

## Method and source trust

- Refs are frozen to the SHA above; `wiki/Home.md` and several dated docs precede this snapshot.
- Exact code matches are stronger than assertions in README. A similarity score is diagnostic, **not** a copied-code percentage.
- Full source and runtime have different denominators. The 21.77% number is matched lines in non-vendor first-party runtime source, excluding tests, scripts, deployment, docs and vendored files.
- No clone of the proprietary remote Desktop Commander implementation is possible from its public repository; only its documentation/manifests can be compared.
- No production service was stopped, upgraded, reconfigured or restarted as part of this research.

## Canonical internal references

- [Architecture](../ARCHITECTURE.md), [operating model](../OPERATING-MODEL.md), [protocol v1](../protocol/v1.md), [security](../SECURITY.md).
- [Foundation reconciliation](../FOUNDATION.md), [roadmap](../ROADMAP.md), [migration](../MIGRATION.md), [release](../RELEASE.md), [canary](../CANARY.md).
- [Vendor replacement](../VENDOR-REPLACEMENT-AND-ROLLOUT.md), [fleet visibility](../FLEET-VISIBILITY.md), [alpha delivery](../ALPHA-DELIVERY.md).
- [Upstream pin](../../upstream.lock.json), [vendor provenance](../../vendor/upstream-desktop-commander/PROVENANCE.txt), [third-party terms](../../THIRD_PARTY.md).

## Upstream interpretation

Cognition's DeepWiki offers indexed generated repository documentation, source-linked answers and diagrams; its public GitHub repo explains the integration rather than publishing a full local generation engine. The DeepWiki MCP `read_wiki_structure` returned *repository not found* for this private Commander repo on 19 September. This edition therefore extracts data locally; no invented DeepWiki index, fabricated citations or model-generated claims of reading private files.
