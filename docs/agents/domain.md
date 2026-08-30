# Domain Documentation

ChefGroep Commander is a multi-package repository. Agents should therefore treat domain context as potentially multi-context while keeping context artifacts lazy: discover and read them when they exist; do not create speculative context files just to satisfy a repository shape.

## Discovery order

Before changing a domain area:

1. Read root `CONTEXT-MAP.md` when it exists and follow only entries relevant to the work.
2. Read the relevant context's `CONTEXT.md` when the map or owning area provides one.
3. Read applicable system-wide decisions under `docs/adr/`.
4. Read context-local ADRs when a context explicitly owns them.

If `CONTEXT-MAP.md`, a context `CONTEXT.md`, or context-local ADRs do not exist, proceed silently with the repository's existing architecture and source-of-truth documents. Their absence is not itself a defect or a reason to scaffold placeholder files.

## Context boundaries

The presence of multiple directories under `packages/` is evidence that Commander can contain multiple contexts; it is not enough to infer bounded-context names, ownership, or vocabulary. Those are created when domain-modeling work resolves real concepts and boundaries.

System-wide architectural decisions remain under `docs/adr/`. A context-local document must not silently override a system ADR; surface the conflict and update architectural authority explicitly when a decision genuinely changes.

## Vocabulary

When a relevant `CONTEXT.md` defines a domain term, use that vocabulary in issues, plans, tests, and implementation. When no context glossary exists, use the terminology already established by the repository's source-of-truth documents rather than inventing synonyms.
