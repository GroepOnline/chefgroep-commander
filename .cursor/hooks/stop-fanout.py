#!/usr/bin/env python3
import json
import sys

FOLLOWUP = """The stop hook caught a completed turn. Before the next stop, fan out once, in parallel, and then stop.

Read and apply every poteto principle skill to the diff, one seat per principle, same grounding, disjoint notes:
principle-attack-the-premise, principle-boundary-discipline, principle-build-the-lever, principle-encode-lessons-in-structure, principle-exhaust-the-design-space, principle-experience-first, principle-explain-the-number, principle-fix-root-causes, principle-foundational-thinking, principle-guard-the-context-window, principle-laziness-protocol, principle-make-operations-idempotent, principle-migrate-callers-then-delete-legacy-apis, principle-minimize-reader-load, principle-model-the-domain, principle-never-block-on-the-human, principle-outcome-oriented-execution, principle-prove-it-works, principle-redesign-from-first-principles, principle-separate-before-serializing-shared-state, principle-sequence-verifiable-units, principle-subtract-before-you-add, principle-test-behavior-not-implementation, principle-type-system-discipline.

In the same wave, run the thermos reviews on the diff: thermo-nuclear-code-quality-review and thermo-nuclear-review.

In the same wave, run a chefgroep-arena same-brief fan-out. The artifact is a review of this turn's diff against the benchmark checklist, not a second daemon. Pick a base, graft one or two findings, and verify them.

Do not open a follow-up loop after that wave. This hook already consumed its one pass."""


def main():
    payload = json.load(sys.stdin)
    if payload.get("status") != "completed" or payload.get("loop_count", 0) >= 1:
        print("{}")
        return
    print(json.dumps({"followup_message": FOLLOWUP}))


if __name__ == "__main__":
    try:
        main()
    except Exception:
        print("{}")
        sys.exit(0)
