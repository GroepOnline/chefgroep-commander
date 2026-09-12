# Judge contract

Readonly. Different model family from the parent when possible.

## Inputs

- Mode (same-brief | coverage)
- Shared rubric
- Per-candidate: path label, brief, `STATUS.md`, HEAD SHA at fan-out end
- Forbidden: later tip commits the coordinator already pushed

## Scoring

Score each rubric criterion. Do not score holistic vibe.

Coverage: verdict is SHIP or HOLD **per candidate**, with follow-ups listed
as HOLD reasons or "SHIP with follow-ups" only when the follow-up is
coordinator wiring (glob/lint), not missing product invariants.

Same-brief: recommend one base and name one or two grafts from losers.

## Independence

Do not trust baker STATUS. Read the owned diff. A wall-crossing edit is HOLD.
Self-accepted ADRs or undisclosed hook bypasses are HOLD reasons.

SHA vs tip: name the OID scored. If the parent already moved the tip, say
the verdict does not cover the new OID. Prefer re-running gates on an
archive/worktree of that OID, with the merge-base SHA as an environment
control when the harness itself is failing. For each rubric invariant a baker
says a test enforces, flip that invariant in the throwaway tree and confirm
the named test fails; a test that stays green is a HOLD reason.

## Not in scope

- Opening PRs
- Live fleet
- Killing the shared Cloud gateway
- Exact-head latch / `merge-gate` (parent + CI)
