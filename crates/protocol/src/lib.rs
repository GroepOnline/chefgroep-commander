//! Commander protocol v1 type stubs.
//!
//! Compiled as part of the native workspace from CHE-201 onward.
//! Canonical schema: packages/protocol/schema/v1.json

#![allow(dead_code)]

pub const SCHEMA_VERSION: u32 = 1;
pub const PROTOCOL_ID: &str = "chefgroep.commander.protocol.v1";
pub const DEFAULT_WINDOW_BYTES: usize = 8192;

/// Canonical address. Never a PID.
pub struct Address {
    pub device_id: String,
    pub session_id: String,
    pub job_id: String,
}

pub struct Device {
    pub protocol: &'static str,
    pub schema_version: u32,
    pub device_id: String,
    pub hostname: String,
    pub os: Option<String>,
    pub arch: Option<String>,
}

/// Session env carries key names only, never values.
pub struct Session {
    pub protocol: &'static str,
    pub schema_version: u32,
    pub device_id: String,
    pub session_id: String,
    pub cwd: String,
    pub env_keys: Vec<String>,
    pub owner: Option<String>,
}

pub struct Job {
    pub protocol: &'static str,
    pub schema_version: u32,
    pub device_id: String,
    pub session_id: String,
    pub job_id: String,
    /// Local process attribute. Not a cross-device route key.
    pub pid: Option<i32>,
    pub state: String,
}

pub struct RunRequest {
    pub protocol: &'static str,
    pub schema_version: u32,
    pub device_id: String,
    pub session_id: String,
    pub job_id: Option<String>,
    pub command: String,
    pub cwd: Option<String>,
    pub timeout_ms: Option<u64>,
    pub wait: String,
}

pub struct BlobRef {
    pub kind: &'static str,
    pub id: String,
    pub sha256: String,
    pub bytes: u64,
}

pub struct FileChange {
    pub path: String,
    pub op: String,
    pub hash: Option<String>,
}

/// Structured execution result. stdout/stderr are bounded windows.
pub struct RunResult {
    pub protocol: &'static str,
    pub schema_version: u32,
    pub status: String,
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub stdout_cursor: u64,
    pub stderr_cursor: u64,
    pub stdout_blob_ref: Option<BlobRef>,
    pub stderr_blob_ref: Option<BlobRef>,
    pub duration_ms: u64,
    pub cwd: String,
    pub host: String,
    pub device_id: String,
    pub session_id: String,
    pub job_id: String,
    pub pid: Option<i32>,
    pub files_changed: Vec<FileChange>,
    pub snapshot_id: Option<String>,
    pub audit_id: Option<String>,
}

impl Address {
    pub fn format(&self) -> String {
        format!("{}/{}/{}", self.device_id, self.session_id, self.job_id)
    }
}
