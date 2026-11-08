# Commander Release verification

## Source checks

Run from the canonical [Commander repository](https://github.com/GroepOnline/chefgroep-commander) at the source revision recorded by the consuming package. These tests validate implementation contracts; they do not establish an authenticated live connection.

```bash
node scripts/local-verify.mjs tests/release/publish-gates.test.mjs tests/gateway/release-identity.test.mjs
```

Read the source revision of [`docs/RELEASE.md`](https://github.com/GroepOnline/chefgroep-commander/blob/main/docs/RELEASE.md) before applying its deployment-specific procedure. The main-branch link is navigational; the package source lock determines the audited revision.

## Runtime evidence

For each gate, record its exact SHA or artifact identity, check result and observation time. Leave missing runtime or ordinary ChatGPT acceptance explicitly incomplete.

Use tool names and required fields discovered from the authenticated connection. Keep credentials, full terminal dumps and private file contents out of the evidence. When live access is unavailable, report only source verification and the concrete missing connection or capability.
