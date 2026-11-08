# Commander Execution verification

## Source checks

Run from the canonical [Commander repository](https://github.com/GroepOnline/chefgroep-commander) at the source revision recorded by the consuming package. These tests validate implementation contracts; they do not establish an authenticated live connection.

```bash
node scripts/local-verify.mjs tests/jobs/shell-capability.test.mjs tests/jobs/idempotency-store.test.mjs
```

Read the source revision of [`docs/COMMANDER-OPERATIONS.md`](https://github.com/GroepOnline/chefgroep-commander/blob/main/docs/COMMANDER-OPERATIONS.md) before applying its deployment-specific procedure. The main-branch link is navigational; the package source lock determines the audited revision.

## Runtime evidence

Summarize structured status and bounded evidence. Do not publish raw terminal dumps,
secrets or private files. Verify the intended effect before saying the operation succeeded.

Use tool names and required fields discovered from the authenticated connection. Keep credentials, full terminal dumps and private file contents out of the evidence. When live access is unavailable, report only source verification and the concrete missing connection or capability.
