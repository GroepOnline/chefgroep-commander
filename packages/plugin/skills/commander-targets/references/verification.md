# Commander Targets verification

## Source checks

Run from the canonical [Commander repository](https://github.com/GroepOnline/chefgroep-commander) at the source revision recorded by the consuming package. These tests validate implementation contracts; they do not establish an authenticated live connection.

```bash
node scripts/local-verify.mjs tests/gateway/target-prepare.test.mjs tests/targets/provider.test.mjs
```

Read the source revision of [`docs/OPTIONAL-EXECUTION-ROUTES.md`](https://github.com/GroepOnline/chefgroep-commander/blob/main/docs/OPTIONAL-EXECUTION-ROUTES.md) before applying its deployment-specific procedure. The main-branch link is navigational; the package source lock determines the audited revision.

## Runtime evidence

Record the returned target_id, state, capabilities, provider_ref and evidence; record lease or expiry only when actually returned. Preparation success does not establish that the user task ran or that cleanup completed.

Use tool names and required fields discovered from the authenticated connection. Keep credentials, full terminal dumps and private file contents out of the evidence. When live access is unavailable, report only source verification and the concrete missing connection or capability.
