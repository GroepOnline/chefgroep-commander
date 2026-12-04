# Optional offline release companions

This standalone packaging tool recovers the Web/MCP profiles, plugin ZIP and
source documentation bundle. It does **not** change the trusted publisher or the
mandatory release matrix in [RELEASE.md](RELEASE.md). It does not deploy, push an
image, publish a release, resolve dependencies, or register a ChatGPT app.

## Inputs and version authority

`package.json` at the exact tagged commit is the version authority.
The explicit `v<version>` tag must resolve to the supplied full commit SHA. A dirty
working copy cannot replace immutable source documentation or its graph.

Use a dedicated, private directory containing exactly:

- Both `chefgroep-commander-<sha12>-<target>.tar.gz` native archives, for
  `x86_64-unknown-linux-gnu` and `aarch64-unknown-linux-gnu`.
- `chefgroep-commander-plugin-v<version>.tar.gz`.
- A matching `.sha256` sidecar for each input archive.

Verify publisher provenance/attestations independently before supplying inputs.
Checksums and embedded manifests alone do not authenticate a producer. Node
22.22.1+, Git, GNU tar, Bash and gzip must be available. No package install is
needed for this tool. Tests additionally use `unzip`.
Child tools receive only PATH, HOME, the temporary directory and fixed locale/tar
settings, not the caller's service-secret environment.

Set `RELEASE_TAG`, `RELEASE_SHA`, and `PRIVATE_DIST` for the independently verified
artifact before running either command; set `IMAGE_DIGEST` to the verified sha256 digest for finalization.

```sh
node scripts/package-release-companions.mjs --mode=prepare \
  --tag="$RELEASE_TAG" --sha="$RELEASE_SHA" --dist="$PRIVATE_DIST"
```

The command adds four Web/MCP tarballs (one per role and architecture), a plugin
ZIP, and a documentation tarball, each with a checksum sidecar. Profiles are
self-contained derivatives of the native runtime, not separate implementations.
Their manifest binds the input native archive digest, source SHA, version and
target. Documentation comes from `git archive <SHA>` and contains `docs/`, `wiki/`,
README, AGENTS and the source-derived JSON/DOT/HTML graph. The graph describes
static declarations, not live fleet health. Keep private documentation private.

## Archive safety

Every input, including the Git documentation archive, is inspected before any
extraction. The tool lists and extracts the same private snapshot with GNU tar,
so GNU long names and PAX overrides use the same effective names. Absolute paths,
parent traversal, ambiguous escaped names, duplicate paths, file/directory
conflicts, **all symbolic links and hardlinks**, and special files fail closed.
It does not try to follow or repair links. The native builder already disables
npm bin links; an otherwise legitimate archive containing any link is unsupported.
Each input file and the expanded contents of each archive are limited to 512 MiB;
each archive is limited to 100,000 entries. Extraction never preserves ownership
or privileged permissions.

Native `SHA256SUMS` must cover every regular file except itself exactly once.
Paths are validated before reads; an attacker-controlled checksum file is not
passed to `sha256sum -c`. Native source SHA, Git tree, target, version, epoch and
binary digest must match. All derivation completes in temporary storage before
outputs are copied with exclusive creation. Existing files, including dangling
symlinks, are never overwritten. A failed final copy can leave a partial set;
discard that task-owned output directory and retry with fresh inputs. No index
is produced by `prepare`.

## Offline finalization

After the independent trusted publisher supplies `release-image.json`, obtain
the expected registry digest through its verified provenance/registry evidence,
**not by copying the unverified receipt's digest**. Run:

```sh
node scripts/package-release-companions.mjs --mode=finalize \
  --tag="$RELEASE_TAG" --sha="$RELEASE_SHA" --dist="$PRIVATE_DIST" \
  --image-digest="$IMAGE_DIGEST"
```

Finalization requires the current publisher's schema-v1 OCI receipt: `source_sha`,
`tag`, GHCR image name, exact supplied digest, both platforms, both successful
runtime probe flags and `native_artifacts_reused: true`. It re-derives all
companions from the checked inputs and immutable Git source, then compares bytes.
A forged/rehashed profile, docs archive or ZIP cannot pass solely on its manifest.
Unknown/missing archives fail closed. The resulting `release-index.json` and its
sidecar bind source, graph, immutable image reference, asset sizes and digests.

This remains an **offline consistency check**, not registry access, signature or
attestation verification. It trusts independently verified inputs and the caller's
expected digest. Keep the input/output directory exclusively owned during a run.
No packaging result proves installed bytes, rollback, OAuth consent, MCP
initialize/tools/list, explicit remote-device routing or ChatGPT client acceptance.

## Runtime profiles

`bin/commander-web` sets `COMMANDER_CONNECT_UI=1`. `bin/commander-mcp` sets
`COMMANDER_CONNECT_UI=0` and `COMMANDER_APP_UI=0`. Both invoke the existing
`packages/gateway/src/cli.mjs`, sharing its authentication and routing policy.
Configure device identity, allowed directories, approved authentication and
private ports outside the package. Co-deployed profiles need distinct ports.
Never package credentials or bypass authenticated ingress. See [MIGRATION.md](MIGRATION.md)
for the authoritative installer and activation procedure.

## Validation and integration

```sh
node --check scripts/package-release-companions.mjs
node --test --test-reporter spec scripts/ci/package-release-companions.test.mjs
```

The tool is opt-in. Canonical lint discovery includes its source and tests.
The `scripts/ci/*.test.mjs` glob runs its regressions in root `test` and
`test:release`. A standalone script-test change widens local pre-push to the full suite.
No publisher workflow change is implied or authorized by this tool.
