# Commander Workspace verification

## Source checks

Run from the canonical [Commander repository](https://github.com/GroepOnline/chefgroep-commander) at the source revision recorded by the consuming package. These tests validate implementation contracts; they do not establish an authenticated live connection.

```bash
node scripts/local-verify.mjs tests/files/workspace-inspection-hooks.test.mjs tests/files/workspace-transaction.test.mjs
```

Read the source revision of [`docs/WORKSPACE.md`](https://github.com/GroepOnline/chefgroep-commander/blob/main/docs/WORKSPACE.md) before applying its deployment-specific procedure. The main-branch link is navigational; the package source lock determines the audited revision.

## Runtime evidence

Report the observed device, root, head_sha, dirty state and fingerprint. For changes, include the lease identity, changed paths and verification outcome; a successful mutation alone is not release proof.

Use tool names and required fields discovered from the authenticated connection. Keep credentials, full terminal dumps and private file contents out of the evidence. When live access is unavailable, report only source verification and the concrete missing connection or capability.
