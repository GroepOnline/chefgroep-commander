//! Device-local Commander daemon core.
//!
//! CHE-201 established the native runtime ledger. CHE-203 moved configured
//! process/task ownership into `commanderd`; CHE-213 moved configured search
//! ownership native; CHE-165 owns a device-local native snapshot store.
//! Node remains compatibility glue/fallback while audit ownership converges
//! separately.
//! CHE-165 remains the search/files convergence contract for the transitional seam.

#![allow(dead_code)]

#[cfg(unix)]
pub mod process;
pub mod runtime;
pub mod search;
pub mod snapshot;
#[cfg(unix)]
pub mod supervise;

pub const DEFAULT_RING_BYTES: usize = 1024 * 1024;

/// Wait policy for `machine.run`. Timeout here is "return now", not always kill.
pub enum WaitPolicy {
    Exit,
    Regex,
    Idle,
    Timeout,
}

/// Canonical job identity. `pid` is a local attribute, never a route key.
pub struct PtyJob {
    pub device_id: String,
    pub session_id: String,
    pub job_id: String,
    pub pid: Option<i32>,
    pub pgid: Option<i32>,
    pub state: String,
}

/// Byte ring. Cursor is the absolute end offset of the full stream.
pub struct OutputRing {
    pub stdout_cursor: u64,
    pub stderr_cursor: u64,
    pub cap: usize,
}

pub struct SessionOverlay {
    pub device_id: String,
    pub session_id: String,
    pub cwd: String,
    /// Key names only at the protocol edge. Values stay device-local.
    pub env_keys: Vec<String>,
}

impl PtyJob {
    pub fn address(&self) -> String {
        format!("{}/{}/{}", self.device_id, self.session_id, self.job_id)
    }
}
