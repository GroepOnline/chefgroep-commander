use chefgroep_commander_protocol::SCHEMA_VERSION;
use serde::{Deserialize, Serialize};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

const BANNED_STATE_COMPONENTS: &[&str] = &[".claude-server-commander", ".desktop-commander-device"];

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RuntimeState {
    Open,
    Running,
    Exited,
    Signaled,
    Failed,
    Timeout,
    Cancelled,
    Lost,
}

impl RuntimeState {
    pub fn is_running(&self) -> bool {
        matches!(self, Self::Running)
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct SessionRecord {
    pub session_id: String,
    pub cwd: String,
    pub state: RuntimeState,
    pub updated_at_ms: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct JobRecord {
    pub job_id: String,
    pub session_id: String,
    pub pid: Option<i32>,
    pub pgid: Option<i32>,
    pub state: RuntimeState,
    pub exit_code: Option<i32>,
    pub signal: Option<String>,
    #[serde(default)]
    pub runtime_owner: Option<String>,
    /// The old process identity is not enough to prove that cleanup is safe.
    /// Kept across restarts until an operator independently completes cleanup.
    #[serde(default, skip_serializing_if = "is_false")]
    pub cleanup_pending: bool,
    pub reason: Option<String>,
    pub updated_at_ms: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct TaskRecord {
    pub task_id: String,
    pub session_id: String,
    pub job_id: Option<String>,
    #[serde(default)]
    pub agent_type: Option<String>,
    #[serde(default)]
    pub cwd: Option<String>,
    pub state: RuntimeState,
    pub reason: Option<String>,
    pub updated_at_ms: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct RuntimeSnapshot {
    pub schema_version: u32,
    pub device_id: String,
    pub sessions: Vec<SessionRecord>,
    pub jobs: Vec<JobRecord>,
    pub tasks: Vec<TaskRecord>,
}

impl RuntimeSnapshot {
    pub fn empty(device_id: impl Into<String>) -> Self {
        Self {
            schema_version: SCHEMA_VERSION,
            device_id: device_id.into(),
            sessions: Vec::new(),
            jobs: Vec::new(),
            tasks: Vec::new(),
        }
    }
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct ReconcileSummary {
    pub jobs_checked: usize,
    pub jobs_lost: usize,
    pub jobs_alive: usize,
    pub tasks_checked: usize,
    pub tasks_lost: usize,
    #[serde(default)]
    pub cleanup_pending: usize,
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct NativeOrphanSummary {
    pub jobs_checked: usize,
    pub process_groups_killed: usize,
    pub jobs_lost: usize,
    pub tasks_lost: usize,
    #[serde(default)]
    pub cleanup_pending: usize,
}

fn is_false(value: &bool) -> bool {
    !*value
}

#[derive(Debug)]
pub struct RuntimeLedger {
    path: PathBuf,
    snapshot: RuntimeSnapshot,
    dirty: AtomicBool,
    persist_count: AtomicU64,
}

impl RuntimeLedger {
    pub fn load_or_new(path: impl Into<PathBuf>, device_id: &str) -> io::Result<Self> {
        let path = path.into();
        assert_safe_state_path(&path)?;
        if !path.exists() {
            return Ok(Self {
                path,
                snapshot: RuntimeSnapshot::empty(device_id),
                dirty: AtomicBool::new(false),
                persist_count: AtomicU64::new(0),
            });
        }
        let bytes = fs::read(&path)?;
        let snapshot: RuntimeSnapshot = serde_json::from_slice(&bytes)
            .map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err))?;
        if snapshot.device_id != device_id {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                format!(
                    "runtime state belongs to {}, not {}",
                    snapshot.device_id, device_id
                ),
            ));
        }
        Ok(Self {
            path,
            snapshot,
            dirty: AtomicBool::new(false),
            persist_count: AtomicU64::new(0),
        })
    }

    pub fn snapshot(&self) -> &RuntimeSnapshot {
        &self.snapshot
    }

    pub fn snapshot_mut(&mut self) -> &mut RuntimeSnapshot {
        *self.dirty.get_mut() = true;
        &mut self.snapshot
    }

    pub fn is_dirty(&self) -> bool {
        self.dirty.load(Ordering::Relaxed)
    }

    pub fn persist_count(&self) -> u64 {
        self.persist_count.load(Ordering::Relaxed)
    }

    pub fn native_cleanup_pending_count(&self) -> usize {
        self.snapshot
            .jobs
            .iter()
            .filter(|job| job.cleanup_pending)
            .count()
    }

    pub fn persist(&self) -> io::Result<()> {
        if let Some(parent) = self.path.parent() {
            fs::create_dir_all(parent)?;
        }
        let payload = serde_json::to_vec_pretty(&self.snapshot)
            .map_err(|err| io::Error::new(io::ErrorKind::InvalidData, err))?;
        let tmp = self
            .path
            .with_extension(format!("tmp-{}", std::process::id()));
        let mut options = OpenOptions::new();
        options.create(true).truncate(true).write(true);
        let mut file = options.open(&tmp)?;
        restrict_permissions(&file)?;
        file.write_all(&payload)?;
        file.write_all(b"\n")?;
        file.sync_all()?;
        fs::rename(&tmp, &self.path)?;
        sync_parent(&self.path)?;
        self.dirty.store(false, Ordering::Relaxed);
        self.persist_count.fetch_add(1, Ordering::Relaxed);
        Ok(())
    }

    pub fn persist_if_dirty(&mut self) -> io::Result<bool> {
        if !self.is_dirty() {
            return Ok(false);
        }
        self.persist()?;
        Ok(true)
    }

    pub fn reconcile(&mut self) -> ReconcileSummary {
        let tasks_checked = self
            .snapshot
            .tasks
            .iter()
            .filter(|task| task.state.is_running())
            .count();
        // The general CLI must not turn an unowned native job terminal without
        // its persistent cleanup marker, which would bypass supervisor startup.
        let native = self.reconcile_native_orphans();
        let mut summary = ReconcileSummary {
            jobs_checked: native.jobs_checked,
            jobs_lost: native.jobs_lost,
            tasks_checked,
            tasks_lost: native.tasks_lost,
            cleanup_pending: native.cleanup_pending,
            ..ReconcileSummary::default()
        };
        let now = now_ms();
        let mut dirty = false;
        for job in &mut self.snapshot.jobs {
            if !job.state.is_running() {
                continue;
            }
            summary.jobs_checked += 1;
            match job.pid {
                Some(pid) if process_exists(pid) => {
                    summary.jobs_alive += 1;
                }
                _ => {
                    job.state = RuntimeState::Lost;
                    job.reason = Some("process_missing_after_restart".to_string());
                    job.updated_at_ms = now;
                    summary.jobs_lost += 1;
                    dirty = true;
                }
            }
        }

        let running_job_ids: std::collections::HashSet<String> = self
            .snapshot
            .jobs
            .iter()
            .filter(|job| job.state.is_running())
            .map(|job| job.job_id.clone())
            .collect();
        for task in &mut self.snapshot.tasks {
            if !task.state.is_running() {
                continue;
            }
            let job_alive = task
                .job_id
                .as_ref()
                .map(|job_id| running_job_ids.contains(job_id))
                .unwrap_or(false);
            if !job_alive {
                task.state = RuntimeState::Lost;
                task.reason = Some("linked_job_not_running_after_restart".to_string());
                task.updated_at_ms = now;
                summary.tasks_lost += 1;
                dirty = true;
            }
        }
        if dirty {
            *self.dirty.get_mut() = true;
        }
        summary
    }

    /// A restarted commanderd cannot safely reattach stdio/child handles to a
    /// process it spawned before the crash. Native-owned RUNNING records are
    /// therefore marked lost with a persistent cleanup quarantine. A stored
    /// PGID may already belong to an unrelated process, so it is never signaled.
    /// Node-owned/transitional jobs are never changed here.
    /// A running task becomes lost when its linked job is terminal, missing,
    /// or unassigned, even if this restart did not change that job's state.
    pub fn reconcile_native_orphans(&mut self) -> NativeOrphanSummary {
        let mut summary = NativeOrphanSummary::default();
        let now = now_ms();
        let mut lost_job_ids = std::collections::HashSet::new();
        let mut dirty = false;

        for job in &mut self.snapshot.jobs {
            if job.runtime_owner.as_deref() != Some("commanderd") {
                continue;
            }
            // Older versions claimed cleanup after signaling an unverified
            // PGID. Preserve that uncertainty when reading their lost records.
            if job.state == RuntimeState::Lost
                && matches!(
                    job.reason.as_deref(),
                    Some("native_owner_restart_not_reattachable" | "process_missing_after_restart")
                )
            {
                job.cleanup_pending = true;
                job.reason = Some("native_owner_restart_cleanup_unverified".to_string());
                job.updated_at_ms = now;
                dirty = true;
            }
            if !job.state.is_running() {
                continue;
            }
            summary.jobs_checked += 1;
            job.state = RuntimeState::Lost;
            job.cleanup_pending = true;
            job.reason = Some("native_owner_restart_cleanup_unverified".to_string());
            job.updated_at_ms = now;
            lost_job_ids.insert(job.job_id.clone());
            summary.jobs_lost += 1;
            dirty = true;
        }

        let running_job_ids: std::collections::HashSet<_> = self
            .snapshot
            .jobs
            .iter()
            .filter(|job| job.state.is_running())
            .map(|job| job.job_id.as_str())
            .collect();
        for task in &mut self.snapshot.tasks {
            if !task.state.is_running() {
                continue;
            }
            let linked_running = task
                .job_id
                .as_deref()
                .map(|job_id| running_job_ids.contains(job_id))
                .unwrap_or(false);
            if !linked_running {
                let newly_lost = task
                    .job_id
                    .as_ref()
                    .is_some_and(|job_id| lost_job_ids.contains(job_id));
                task.state = RuntimeState::Lost;
                task.reason = Some(
                    if newly_lost {
                        "native_linked_job_lost_after_restart"
                    } else {
                        "linked_job_not_running_after_restart"
                    }
                    .to_string(),
                );
                task.updated_at_ms = now;
                summary.tasks_lost += 1;
                dirty = true;
            }
        }
        if dirty {
            *self.dirty.get_mut() = true;
        }
        summary.cleanup_pending = self.native_cleanup_pending_count();
        summary
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

#[cfg(unix)]
pub fn process_exists(pid: i32) -> bool {
    if pid <= 0 {
        return false;
    }
    let rc = unsafe { libc::kill(pid, 0) };
    if rc == 0 {
        return true;
    }
    matches!(io::Error::last_os_error().raw_os_error(), Some(libc::EPERM))
}

#[cfg(not(unix))]
pub fn process_exists(_pid: i32) -> bool {
    false
}

fn assert_safe_state_path(path: &Path) -> io::Result<()> {
    for component in path.components() {
        let value = component.as_os_str().to_string_lossy();
        if BANNED_STATE_COMPONENTS
            .iter()
            .any(|banned| value == *banned)
        {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                format!(
                    "refusing vendor Desktop Commander state path: {}",
                    path.display()
                ),
            ));
        }
    }
    Ok(())
}

#[cfg(unix)]
fn restrict_permissions(file: &File) -> io::Result<()> {
    use std::os::unix::fs::PermissionsExt;
    let mut permissions = file.metadata()?.permissions();
    permissions.set_mode(0o600);
    file.set_permissions(permissions)
}

#[cfg(not(unix))]
fn restrict_permissions(_file: &File) -> io::Result<()> {
    Ok(())
}

fn sync_parent(path: &Path) -> io::Result<()> {
    let Some(parent) = path.parent() else {
        return Ok(());
    };
    match File::open(parent) {
        Ok(dir) => dir.sync_all(),
        Err(_err) if cfg!(windows) => Ok(()),
        Err(err) => Err(err),
    }
}

#[cfg(test)]
#[path = "runtime_tests.rs"]
mod tests;
