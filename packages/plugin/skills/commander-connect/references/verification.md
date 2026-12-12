# Commander Connect verification

## Source checks

Run from the canonical [Commander repository](https://github.com/GroepOnline/chefgroep-commander) at the source revision recorded by the consuming package. These tests validate implementation contracts; they do not establish an authenticated live connection.

```bash
node scripts/local-verify.mjs tests/gateway/app-package.test.mjs
```

Read the source revision of [`docs/CHATGPT-APP.md`](https://github.com/GroepOnline/chefgroep-commander/blob/main/docs/CHATGPT-APP.md) before applying its deployment-specific procedure. The main-branch link is navigational; the package source lock determines the audited revision.

## Runtime evidence

Record the connection identity, advertised tools/resources and an authenticated capability or inventory read. For device-targeted work, also record the explicit selected device/root and harmless target read. Preserve any denial; package generation or app mapping alone is not live acceptance.

Use tool names and required fields discovered from the authenticated connection. Keep credentials, full terminal dumps and private file contents out of the evidence. When live access is unavailable, report only source verification and the concrete missing connection or capability.
