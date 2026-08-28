# Residual Review Findings

Source: `ce-code-review` run `20260828-142931-1ce99f1f` for the Compound Engineering overlay alignment plan.

- P2, `tests/provenance/ce-overlay.test.mjs:130` — Ignore probe misses local yaml that git add takes. Conflicts with KTD2: the tracked ChefFactory-compatible `.compound-engineering/*.local.yaml` rule intentionally covers the canonical checkout-local file without widening the settled ignore contract. Advisory only; no code change applied.
