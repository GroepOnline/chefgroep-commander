//! Content-addressed pre-image snapshots + revert — transitional implementation seam.
//!
//! Node bootstrap lives in `packages/files/` (atomic write, expected_hash,
//! occurrence checks, dry-run, snapshot/revert). This module names the future
//! commanderd API. The crate now builds; native snapshot ownership is still pending.

#![allow(dead_code)]

pub struct SnapshotId(pub String);

pub struct NativeSnapshotStore;

impl NativeSnapshotStore {
    pub fn not_built_on_joep() -> &'static str {
        "content-addressed snapshots currently run in packages/files (Node)"
    }
}
