# `@chefgroep/commander-execution-workspace`

Concrete `workspace.patch` handlers for `ExecutionRuntime`.

This package bridges the transport-independent execution scheduler to the
existing `WorkspaceTransactionEngine`. It does not add a second file engine,
lease model, snapshot store, or transport surface.

Operation input stays outside the execution ledger behind `input_ref`. The
adapter resolves that reference only when a handler executes. Applied receipts
persist only the existing durable `snapshot_id` reference.

Verification derives the expected postcondition from immutable snapshot
metadata and re-observes the file. Single-file rollback with `expectedHashes`
uses the FileEngine guarded revert path, not an overwrite rename after a hash
precheck. Missing or corrupt pre-image blobs fail before target mutation.

Guarded revert stages the pre-image in a private, unique same-directory
`.commander-revert-*` directory. It fsyncs an immutable `intent.json`, the staged
file, and a discovery record under `<snapshotDir>/recovery/<appliedSnapshotId>/`
before displacing the target into that directory. It checks the displaced
inode's hash against the expected post-hash, then publishes via a no-clobber
hard link. Hash conflicts restore the displaced inode with a no-clobber link;
if another writer has recreated the target, both versions are retained and
rollback fails. Revert-to-absence also retains the displaced inode.

Success receipts and failure evidence carry `pre_image_ref` pointing to the
intent, and that reference survives execution-ledger serialization. The index
allows discovery from the applied snapshot after a crash before receipt return.
An intent is **not** proof of completed rollback: reconcile the observed target,
replacement and displaced inode before any manual recovery. There is no automatic
crash replay or artifact garbage collection in this slice. Preserve these files
until writers are quiescent and recovery evidence has been reviewed.

This is loss prevention, **not CAS, isolation, or a multi-file transaction**.
There is a temporary absent-target window. Stable trusted parent directories
and a filesystem supporting hard links and directory fsync are required; sync
errors fail closed. Writers with a pre-opened fd (or another hard link) may
continue writing the displaced inode even after publication. It is retained
even on success, and rollback verification checks its hash as well as the target
pre-image. Verification is a point-in-time observation, not exclusion of future
writes. Legacy unguarded reverts and normal write/edit are not changed here.

Security/egress: recovery directories are owner-only and staged files/manifests
are `0600`; the displaced inode retains its original permissions and identity.
File bytes remain local, never copied to the execution ledger or network. No
new network calls, subprocess services, telemetry, or credentials are introduced.
