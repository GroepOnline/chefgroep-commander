# Evidence

## Purpose

Evidence contracts describe immutable artifact references and compact Brain-safe statements. This package validates references; it does not upload artifacts or require Brain or ChefShare to be available.

## Contracts

`createEvidenceRef` in `packages/evidence/src/index.js` requires a `sha256:` content ID matching a 64-character digest, a nonnegative byte size and an allowed artifact kind. Supported kinds are stdout, stderr, patch, manifest, snapshot, rollback and test. Unexpected fields and secret-like identifiers are rejected.

`createBrainStatement` in the same file accepts a single-line statement of at most 256 Unicode characters and 512 UTF-8 bytes, with up to 32 unique typed references. These are independent bounds.

`buildRunEvidence` joins a run address and output references. A truncated output window needs a digest reference whose byte count agrees with its full-stream cursor. A reference is not a fetch URL and does not prove that a remote store has retained the bytes.

## Modification

Add artifact kinds only with validation and compatibility tests. Keep product storage adapters outside the core contract, and do not add raw output or credentials to semantic statements.

See [audit](audit.md), [data models](../reference/data-models.md) and [extension decisions](../background/decisions.md).

## Key source files

| File | Purpose |
| --- | --- |
| `packages/evidence/src/index.js` | Typed references and safe statements |
| `tests/evidence/evidence.test.mjs` | Contract validation and rejection cases |

## Scope and history

1 source file and 1 evidence test file; file ratio 1.00. See [measurement limits](../by-the-numbers.md).
