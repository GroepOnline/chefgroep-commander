use chefgroep_commander_protocol::SCHEMA_VERSION;
use serde::{Deserialize, Serialize};
use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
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
}

#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct NativeOrphanSummary {
    pub jobs_checked: usize,
    pub process_groups_killed: usize,
    pub jobs_lost: usize,
    pub tasks_lost: usize,
}

#[derive(Debug)]
pub struct RuntimeLedger {
    path: PathBuf,
    snapshot: RuntimeSnapshot,
}

impl RuntimeLedger {
    pub fn load_or_new(path: impl Into<PathBuf>, device_id: &str) -> io::Result<Self> {
        let path = path.into();
        assert_safe_state_path(&path)?;
        if !path.exists() {
            return Ok(Self {
                path,
                snapshot: RuntimeSnapshot::empty(device_id),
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
        Ok(Self { path, snapshot })
    }

    pub fn snapshot(&self) -> &RuntimeSnapshot {
        &self.snapshot
    }

    pub fn snapshot_mut(&mut self) -> &mut RuntimeSnapshot {
        &mut self.snapshot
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
        Ok(())
    }

    pub fn reconcile(&mut self) -> ReconcileSummary {
        let mut summary = ReconcileSummary::default();
        let now = now_ms();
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
            summary.tasks_checked += 1;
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
            }
        }
        summary
    }

    /// A restarted commanderd cannot safely reattach stdio/child handles to a
    /// process it spawned before the crash. Native-owned RUNNING records are
    /// therefore fail-closed: terminate their recorded process group and mark
    /// the job/task lost. Node-owned/transitional jobs are never touched here.
    pub fn reconcile_native_orphans(&mut self) -> NativeOrphanSummary {
        let mut summary = NativeOrphanSummary::default();
        let now = now_ms();
        let mut lost_job_ids = std::collections::HashSet::new();

        for job in &mut self.snapshot.jobs {
            if !job.state.is_running() || job.runtime_owner.as_deref() != Some("commanderd") {
                continue;
            }
            summary.jobs_checked += 1;
            if let Some(pgid) = job.pgid.filter(|value| *value > 1) {
                if terminate_process_group(pgid) {
                    summary.process_groups_killed += 1;
                }
            }
            job.state = RuntimeState::Lost;
            job.reason = Some("native_owner_restart_not_reattachable".to_string());
            job.updated_at_ms = now;
            lost_job_ids.insert(job.job_id.clone());
            summary.jobs_lost += 1;
        }

        for task in &mut self.snapshot.tasks {
            if !task.state.is_running() {
                continue;
            }
            let linked_lost = task
                .job_id
                .as_ref()
                .map(|job_id| lost_job_ids.contains(job_id))
                .unwrap_or(false);
            if linked_lost {
                task.state = RuntimeState::Lost;
                task.reason = Some("native_linked_job_lost_after_restart".to_string());
                task.updated_at_ms = now;
                summary.tasks_lost += 1;
            }
        }
        summary
    }
}

#[cfg(unix)]
fn terminate_process_group(pgid: i32) -> bool {
    if pgid <= 1 {
        return false;
    }
    let rc = unsafe { libc::kill(-pgid, libc::SIGKILL) };
    if rc == 0 {
        return true;
    }
    matches!(io::Error::last_os_error().raw_os_error(), Some(libc::ESRCH))
}

#[cfg(not(unix))]
fn terminate_process_group(_pgid: i32) -> bool {
    false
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
mod tests {
    use super::*;
    use std::env;
    fn test_path(name: &str) -> PathBuf {
        env::temp_dir().join(format!(
            "commanderd-runtime-{name}-{}-{}.json",
            std::process::id(),
            now_ms()
        ))
    }

    fn running_job(job_id: &str, pid: i32) -> JobRecord {
        JobRecord {
            job_id: job_id.to_string(),
            session_id: "ses_test".to_string(),
            pid: Some(pid),
            pgid: Some(pid),
            state: RuntimeState::Running,
            exit_code: None,
            signal: None,
            runtime_owner: None,
            reason: None,
            updated_at_ms: now_ms(),
        }
    }

    #[test]
    fn stale_running_job_and_task_are_reconciled_to_lost() {
        let path = test_path("stale");
        let mut ledger = RuntimeLedger::load_or_new(&path, "dev_test").unwrap();
        ledger
            .snapshot_mut()
            .jobs
            .push(running_job("job_stale", i32::MAX));
        ledger.snapshot_mut().tasks.push(TaskRecord {
            task_id: "task_stale".to_string(),
            session_id: "ses_test".to_string(),
            job_id: Some("job_stale".to_string()),
            agent_type: None,
            cwd: None,
            state: RuntimeState::Running,
            reason: None,
            updated_at_ms: now_ms(),
        });
        ledger.persist().unwrap();

        let mut reloaded = RuntimeLedger::load_or_new(&path, "dev_test").unwrap();
        let summary = reloaded.reconcile();
        assert_eq!(summary.jobs_checked, 1);
        assert_eq!(summary.jobs_lost, 1);
        assert_eq!(summary.tasks_lost, 1);
        assert_eq!(reloaded.snapshot().jobs[0].state, RuntimeState::Lost);
        assert_eq!(reloaded.snapshot().tasks[0].state, RuntimeState::Lost);
        reloaded.persist().unwrap();

        let final_state = RuntimeLedger::load_or_new(&path, "dev_test").unwrap();
        assert_eq!(final_state.snapshot().jobs[0].state, RuntimeState::Lost);
        let _ = fs::remove_file(path);
    }

    #[cfg(unix)]
    #[test]
    fn native_restart_kills_unreattachable_process_group_and_marks_linked_task_lost() {
        use std::os::unix::process::CommandExt;
        use std::process::Command;
        use std::thread;
        use std::time::Duration;

        let mut child = unsafe {
            let mut command = Command::new("/bin/sh");
            command.arg("-c").arg("/bin/sleep 30");
            command.pre_exec(|| {
                if libc::setpgid(0, 0) == -1 {
                    return Err(io::Error::last_os_error());
                }
                Ok(())
            });
            command.spawn().unwrap()
        };
        let pid = child.id() as i32;
        let path = test_path("native-orphan");
        let mut ledger = RuntimeLedger::load_or_new(&path, "dev_native").unwrap();
        let mut job = running_job("job_native_orphan", pid);
        job.runtime_owner = Some("commanderd".to_string());
        ledger.snapshot_mut().jobs.push(job);
        ledger.snapshot_mut().tasks.push(TaskRecord {
            task_id: "task_native_orphan".to_string(),
            session_id: "ses_test".to_string(),
            job_id: Some("job_native_orphan".to_string()),
            agent_type: Some("cursor".to_string()),
            cwd: Some("/tmp".to_string()),
            state: RuntimeState::Running,
            reason: None,
            updated_at_ms: now_ms(),
        });
        ledger.persist().unwrap();

        let summary = ledger.reconcile_native_orphans();
        ledger.persist().unwrap();
        assert_eq!(summary.jobs_checked, 1);
        assert_eq!(summary.process_groups_killed, 1);
        assert_eq!(summary.jobs_lost, 1);
        assert_eq!(summary.tasks_lost, 1);
        assert_eq!(ledger.snapshot().jobs[0].state, RuntimeState::Lost);
        assert_eq!(
            ledger.snapshot().jobs[0].reason.as_deref(),
            Some("native_owner_restart_not_reattachable")
        );
        assert_eq!(ledger.snapshot().tasks[0].state, RuntimeState::Lost);
        thread::sleep(Duration::from_millis(50));
        let _ = child.try_wait();
        assert!(!process_exists(pid));
        let _ = child.wait();
        let _ = fs::remove_file(path);
    }

    #[test]
    fn current_process_remains_running() {
        let path = test_path("alive");
        let mut ledger = RuntimeLedger::load_or_new(&path, "dev_test").unwrap();
        ledger
            .snapshot_mut()
            .jobs
            .push(running_job("job_alive", std::process::id() as i32));
        let summary = ledger.reconcile();
        assert_eq!(summary.jobs_alive, 1);
        assert_eq!(summary.jobs_lost, 0);
        assert_eq!(ledger.snapshot().jobs[0].state, RuntimeState::Running);
        let _ = fs::remove_file(path);
    }

    #[test]
    fn native_orphan_restart_matches_the_holding_rules() {
        let path = test_path("holding");
        let mut ledger = RuntimeLedger::load_or_new(&path, "dev_model").unwrap();
        let cases = [
            (Some("commanderd"), RuntimeState::Running, RuntimeState::Lost),
            (Some("commanderd"), RuntimeState::Exited, RuntimeState::Exited),
            (Some("node"), RuntimeState::Running, RuntimeState::Running),
            (None, RuntimeState::Running, RuntimeState::Running),
        ];
        for (owner, before, after) in cases {
            ledger.snapshot_mut().jobs.clear();
            ledger.snapshot_mut().jobs.push(JobRecord {
                job_id: "job_model".to_string(),
                session_id: "ses".to_string(),
                pid: Some(i32::MAX),
                pgid: None,
                state: before,
                exit_code: None,
                signal: None,
                runtime_owner: owner.map(str::to_string),
                reason: None,
                updated_at_ms: 1,
            });
            ledger.reconcile_native_orphans();
            assert_eq!(ledger.snapshot().jobs[0].state, after);
        }
    }

    #[test]
    fn device_affinity_is_enforced_on_reload() {
        let path = test_path("affinity");
        let ledger = RuntimeLedger::load_or_new(&path, "dev_one").unwrap();
        ledger.persist().unwrap();
        let err = RuntimeLedger::load_or_new(&path, "dev_two").unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::PermissionDenied);
        let _ = fs::remove_file(path);
    }

    #[test]
    fn vendor_state_components_are_rejected() {
        let path = env::temp_dir()
            .join(".desktop-commander-device")
            .join("runtime.json");
        let err = RuntimeLedger::load_or_new(path, "dev_test").unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::PermissionDenied);
    }
}
