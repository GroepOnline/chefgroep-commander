# MCP Origin/Host autoresearch — 2026-10-14

Scope: Commander Streamable HTTP `/mcp` security hardening in PR #198. This is source/CI proof, **not a production canary**.

## Pinned comparable measurements
- Base `main`: `1adbbecae51f5a479222d239c3945b31918984c4`, [successful baseline job](https://github.com/GroepOnline/chefgroep-commander/actions/runs/38524299194/job/115720897102): each of seven samples rejected **0 of 5** hostile `text/plain` POST requests; accepted all **3 of 3** legitimate requests. Two warmups excluded.
- Candidate: `0bcc7a0cde4233635c0010b240cb21c8c068ff0f`, [successful candidate job](https://github.com/GroepOnline/chefgroep-commander/actions/runs/38525373106/job/115724373380): each of seven samples rejected **5 of 5** hostile requests; accepted all **3 of 3** legitimate requests; focused `tests/gateway/streamable-http.test.mjs`: **16 pass, 0 fail**.
- The original mocked header assertion failed because `ServerResponse.writeHead()` does not populate `getHeaders()` in the test dispatch mock; the corrected regression now asserts denial details in mock and `Cache-Control: no-store` on a real HTTP response. Fix: [0bcc7a0](https://github.com/GroepOnline/chefgroep-commander/commit/0bcc7a0cde4233635c0010b240cb21c8c068ff0f).

## Decision and limits
- **Functional correctness: pass on this frozen test corpus.** No tested hostile request reached an initialized MCP session, and positive controls remained accepted.
- **Autoresearch formal verdict: INCONCLUSIVE for statistical generalization.** The primary median has a zero baseline; the benchmark-policy comparison cannot compute a relative effect. Transforming to the equivalent accepted-hostile-count metric gives medians 5→0 but a one-sided median permutation p=0.4801 on seven discrete samples. Five chosen attack types do not establish population-level coverage.
- No proof of live authenticated edge deployment, arbitrary web-origin compatibility or full exact-head merge gates; leave PR draft until those are evidenced.
- The 2026-07-28 MCP transport standard requires rejection of invalid `Origin` with HTTP 403 and recommends localhost binding and authentication: https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2026-07-28/basic/transports/streamable-http.mdx
- Next pre-registered experiment: validate a broader, **distinct** browser-origin and Host attack matrix plus legitimate authenticated/browser clients. Do not interpret repeated identical requests as independent Bernoulli samples.

## Graph reproducibility
Candidate job regenerated and checked the five source-derived graph products, input SHA-256 `3655f525fc35c3ad3d1b91877ec2b875c0e9ab487e4bb68d8cd1b04d1fc06bd4`. The temporary benchmark workflow is intentionally not part of the final change.

## Cycle 2 — 69-case falsification matrix (2026-10-14)

Pre-registered as H2 in the append-only autoresearch ledger **before measurement**. Target: existing hardened MCP Origin/Host gate on PR #198, not a new product-code variant.

- Fixed corpus: **69 distinct Origin/Host combinations**, sent over a real local HTTP socket as POST, OPTIONS and GET; **207/207 returned 403**, and **no anonymous session was allocated** before legitimate controls.
- Anonymous valid controls: **8/8 HTTP 200** (native/no Origin, exact ChatGPT and legacy Origins, loopback host/origin combinations).
- Static bearer controls: **6/6 HTTP 200**, four invalid cases correctly denied, and allowed ChatGPT preflight **204**.
- Local in-process OAuth introspection fixture: **2/2 authorized requests HTTP 200**, hostile Origin POST and preflight both **403 with zero introspection calls**, absent token **401**, insufficient scope **403**, resource metadata **200**. No production identity provider was contacted.
- Focused matrix suite: **2 pass, 0 fail**. Generator: `GRAPH_GENERATED` and `GRAPH_CURRENT` both input SHA-256 `edf292ad4b681f86bb473e7b61177a84c192fefed5eca2be972596fb5acf7443`.
- Evidence: [exact-source read-only evaluation](https://github.com/GroepOnline/chefgroep-commander/actions/runs/38532516064/job/115747492636); [fixture commit](https://github.com/GroepOnline/chefgroep-commander/commit/14e4ae8d885e0e9d883a31c8fe4024ff1bd9fc1e).

**Interpretation:** all pre-registered functional security gates pass on the fixed adversarial corpus, including three HTTP methods and real auth control paths. This is deterministic correctness evidence, not a randomized efficacy estimate and not a live production/edge canary. The earlier zero-baseline statistical limitation remains; this cycle did not introduce a new candidate behavior to estimate a comparative effect. Revisit after latest-head required CI and an authorized runtime canary.
