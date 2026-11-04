use crate::runtime::{JobRecord, RuntimeLedger, RuntimeState};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::io::{self, Read, Write};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

#[cfg(unix)]
use std::os::unix::process::{CommandExt, ExitStatusExt};

const DEFAULT_RING_BYTES: usize = 1024 * 1024;
const DEFAULT_TERMINAL_HISTORY: usize = 256;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum WaitPolicy {
    Exit,
    Regex,
    Idle,
    Timeout,
}

#[derive(Clone, Debug)]
pub struct SpawnRequest {
    pub session_id: String,
    pub job_id: String,
    pub command: String,
    pub executable: Option<String>,
    pub args: Vec<String>,
    pub cwd: String,
    pub env: HashMap<String, String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct ProcessSnapshot {
    pub device_id: String,
    pub session_id: String,
    pub job_id: String,
    pub pid: i32,
    pub pgid: i32,
    pub state: RuntimeState,
    pub exit_code: Option<i32>,
    pub signal: Option<String>,
    pub stdout: String,
    pub stderr: String,
    pub stdout_cursor: u64,
    pub stderr_cursor: u64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
pub struct WaitResult {
    pub snapshot: ProcessSnapshot,
    pub wait_reason: String,
}

#[derive(Debug)]
struct OutputRing {
    bytes: Vec<u8>,
    cursor: u64,
    cap: usize,
    last_output_at_ms: u64,
}

impl OutputRing {
    fn new(cap: usize) -> Self {
        Self {
            bytes: Vec::new(),
            cursor: 0,
            cap,
            last_output_at_ms: now_ms(),
        }
    }

    fn append(&mut self, chunk: &[u8]) {
        self.cursor = self.cursor.saturating_add(chunk.len() as u64);
        self.last_output_at_ms = now_ms();
        self.bytes.extend_from_slice(chunk);
        if self.bytes.len() > self.cap {
            let drop_len = self.bytes.len() - self.cap;
            self.bytes.drain(..drop_len);
        }
    }

    fn text(&self) -> String {
        String::from_utf8_lossy(&self.bytes).into_owned()
    }
}

#[derive(Debug)]
struct NativeJob {
    session_id: String,
    job_id: String,
    child: Child,
    pgid: i32,
    stdout: Arc<Mutex<OutputRing>>,
    stderr: Arc<Mutex<OutputRing>>,
    readers: Vec<thread::JoinHandle<()>>,
    started: Instant,
    state: RuntimeState,
    exit_code: Option<i32>,
    signal: Option<String>,
}

const DRAIN_DEADLINE: Duration = Duration::from_millis(500);
const DRAIN_QUIESCE: Duration = Duration::from_millis(20);

impl NativeJob {
    /// Wait for the stdout/stderr reader threads to reach EOF so the terminal
    /// snapshot includes any output the child flushed just before exiting.
    ///
    /// Readers block on `read()` until their pipe reaches EOF. Once the child is
    /// reaped its write ends are closed, so EOF normally arrives immediately. A
    /// surviving grandchild that inherited the pipe could otherwise hold it open
    /// forever, so instead of an unbounded join we wait until output settles or
    /// a short deadline elapses, then detach any still-running readers.
    fn drain_readers(&mut self) {
        let started = Instant::now();
        loop {
            if self.readers.iter().all(|reader| reader.is_finished()) {
                for reader in self.readers.drain(..) {
                    let _ = reader.join();
                }
                return;
            }
            if started.elapsed() >= DRAIN_DEADLINE {
                self.readers.clear();
                return;
            }
            thread::sleep(DRAIN_QUIESCE);
        }
    }
}

pub struct NativeProcessSupervisor {
    device_id: String,
    ledger: RuntimeLedger,
    jobs: HashMap<String, NativeJob>,
    terminal: HashMap<String, ProcessSnapshot>,
    terminal_order: VecDeque<String>,
    ring_bytes: usize,
}

impl NativeProcessSupervisor {
    pub fn new(device_id: impl Into<String>, ledger: RuntimeLedger) -> Self {
        Self {
            device_id: device_id.into(),
            ledger,
            jobs: HashMap::new(),
            terminal: HashMap::new(),
            terminal_order: VecDeque::new(),
            ring_bytes: DEFAULT_RING_BYTES,
        }
    }

    pub fn spawn(&mut self, request: SpawnRequest) -> io::Result<ProcessSnapshot> {
        if self.jobs.contains_key(&request.job_id)
            || self.terminal.contains_key(&request.job_id)
            || self
                .ledger
                .snapshot()
                .jobs
                .iter()
                .any(|job| job.job_id == request.job_id)
        {
            return Err(io::Error::new(
                io::ErrorKind::AlreadyExists,
                "job_id already exists",
            ));
        }
        let mut command = if let Some(executable) = request.executable.as_deref() {
            let mut command = Command::new(executable);
            command.args(&request.args);
            command
        } else {
            // Non-interactive jobs must not source user login profiles: the
            // explicit allowlisted request.env is the execution authority.
            let mut command = Command::new("/bin/sh");
            command.arg("-c").arg(&request.command);
            command
        };
        command
            .current_dir(&request.cwd)
            .env_clear()
            .envs(&request.env)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        #[cfg(unix)]
        unsafe {
            command.pre_exec(|| {
                if libc::setpgid(0, 0) == -1 {
                    return Err(io::Error::last_os_error());
                }
                Ok(())
            });
        }

        let mut child = command.spawn()?;
        let pid = child.id() as i32;
        let pgid = pid;
        let stdout = Arc::new(Mutex::new(OutputRing::new(self.ring_bytes)));
        let stderr = Arc::new(Mutex::new(OutputRing::new(self.ring_bytes)));
        let mut readers = Vec::new();
        if let Some(stream) = child.stdout.take() {
            readers.push(spawn_reader(stream, Arc::clone(&stdout)));
        }
        if let Some(stream) = child.stderr.take() {
            readers.push(spawn_reader(stream, Arc::clone(&stderr)));
        }

        let job = NativeJob {
            session_id: request.session_id,
            job_id: request.job_id.clone(),
            child,
            pgid,
            stdout,
            stderr,
            readers,
            started: Instant::now(),
            state: RuntimeState::Running,
            exit_code: None,
            signal: None,
        };
        self.jobs.insert(request.job_id.clone(), job);
        self.persist_job(&request.job_id, None)?;
        self.snapshot(&request.job_id)
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "spawned job missing"))
    }

    pub fn write_stdin(&mut self, job_id: &str, input: &str) -> io::Result<()> {
        let job = self
            .jobs
            .get_mut(job_id)
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "unknown job"))?;
        let stdin = job
            .child
            .stdin
            .as_mut()
            .ok_or_else(|| io::Error::new(io::ErrorKind::BrokenPipe, "stdin closed"))?;
        stdin.write_all(input.as_bytes())?;
        stdin.flush()
    }

    pub fn close_stdin(&mut self, job_id: &str) -> io::Result<()> {
        let job = self
            .jobs
            .get_mut(job_id)
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "unknown job"))?;
        job.child.stdin.take();
        Ok(())
    }

    pub fn refresh(&mut self, job_id: &str) -> io::Result<ProcessSnapshot> {
        if !self.jobs.contains_key(job_id) {
            return self
                .snapshot(job_id)
                .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "unknown job"));
        }
        let mut changed = false;
        {
            let job = self
                .jobs
                .get_mut(job_id)
                .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "unknown job"))?;
            if job.state == RuntimeState::Running {
                if let Some(status) = job.child.try_wait()? {
                    // The leader's exit does not end the job (cce85001): signal
                    // any surviving group member first so cleanup never waits
                    // on inherited pipes, and only archive once that signal is
                    // sent. A failed kill keeps the job live so a later refresh
                    // retains cleanup ownership and retries.
                    let cleanup_pending =
                        group_alive(job.pgid) && kill_group(job.pgid, libc::SIGKILL).is_err();
                    if !cleanup_pending {
                        job.drain_readers();
                        apply_exit_status(job, status);
                        changed = true;
                    }
                }
            }
        }
        if changed {
            self.persist_job(job_id, None)?;
            self.archive_terminal(job_id);
        }
        self.snapshot(job_id)
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "unknown job"))
    }

    pub fn snapshot(&self, job_id: &str) -> Option<ProcessSnapshot> {
        if let Some(job) = self.jobs.get(job_id) {
            let stdout = job.stdout.lock().ok()?;
            let stderr = job.stderr.lock().ok()?;
            return Some(ProcessSnapshot {
                device_id: self.device_id.clone(),
                session_id: job.session_id.clone(),
                job_id: job.job_id.clone(),
                pid: job.child.id() as i32,
                pgid: job.pgid,
                state: job.state.clone(),
                exit_code: job.exit_code,
                signal: job.signal.clone(),
                stdout: stdout.text(),
                stderr: stderr.text(),
                stdout_cursor: stdout.cursor,
                stderr_cursor: stderr.cursor,
            });
        }
        self.terminal.get(job_id).cloned()
    }

    pub fn cancel(&mut self, job_id: &str) -> io::Result<ProcessSnapshot> {
        if self.jobs.contains_key(job_id) {
            // Close the race where the OS child has already exited but the
            // in-memory state has not been refreshed yet. Preserve that real
            // terminal outcome instead of rewriting it as Cancelled.
            let snapshot = self.refresh(job_id)?;
            if snapshot.state != RuntimeState::Running {
                return Ok(snapshot);
            }
        } else if let Some(snapshot) = self.terminal.get(job_id).cloned() {
            return Ok(snapshot);
        }
        let pgid = self
            .jobs
            .get(job_id)
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "unknown job"))?
            .pgid;
        kill_group(pgid, libc::SIGTERM)?;
        thread::sleep(Duration::from_millis(50));
        // Escalate on the whole job group, not just the direct child
        // (cce85001): a descendant can outlive the leader after SIGTERM, and
        // skipping SIGKILL then would archive the job with live processes.
        // The un-reaped leader pins the pgid during this probe, so the id
        // cannot refer to an unrelated group.
        let leader_running = self
            .jobs
            .get_mut(job_id)
            .map(|job| job.child.try_wait())
            .transpose()?
            .flatten()
            .is_none();
        let running = leader_running || group_alive(pgid);
        if running {
            let _ = kill_group(pgid, libc::SIGKILL);
        }
        let status = self
            .jobs
            .get_mut(job_id)
            .and_then(|job| job.child.wait().ok());
        if let (Some(job), Some(exit)) = (self.jobs.get_mut(job_id), status) {
            job.drain_readers();
            apply_exit_status(job, exit);
            job.state = RuntimeState::Cancelled;
        }
        self.persist_job(job_id, Some("cancelled"))?;
        self.archive_terminal(job_id);
        self.snapshot(job_id)
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "unknown job"))
    }

    pub fn wait_for(
        &mut self,
        job_id: &str,
        policy: WaitPolicy,
        timeout: Duration,
        regex: Option<&str>,
        idle: Duration,
    ) -> io::Result<WaitResult> {
        let matcher = match (&policy, regex) {
            (WaitPolicy::Regex, Some(value)) => Some(
                Regex::new(value)
                    .map_err(|err| io::Error::new(io::ErrorKind::InvalidInput, err))?,
            ),
            (WaitPolicy::Regex, None) => {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    "wait=regex requires regex",
                ))
            }
            _ => None,
        };

        loop {
            let snapshot = self.refresh(job_id)?;
            if snapshot.state != RuntimeState::Running {
                return Ok(WaitResult {
                    snapshot,
                    wait_reason: "exit".into(),
                });
            }

            if let Some(matcher) = &matcher {
                let combined = format!("{}{}", snapshot.stdout, snapshot.stderr);
                if matcher.is_match(&combined) {
                    return Ok(WaitResult {
                        snapshot,
                        wait_reason: "regex".into(),
                    });
                }
            }

            if policy == WaitPolicy::Idle && self.idle_for(job_id)? >= idle {
                return Ok(WaitResult {
                    snapshot,
                    wait_reason: "idle".into(),
                });
            }

            if self.elapsed(job_id)? >= timeout {
                if policy == WaitPolicy::Exit {
                    let snapshot = self.cancel(job_id)?;
                    return Ok(WaitResult {
                        snapshot,
                        wait_reason: "timeout".into(),
                    });
                }
                return Ok(WaitResult {
                    snapshot,
                    wait_reason: "timeout".into(),
                });
            }
            thread::sleep(Duration::from_millis(20));
        }
    }

    fn elapsed(&self, job_id: &str) -> io::Result<Duration> {
        self.jobs
            .get(job_id)
            .map(|job| job.started.elapsed())
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "unknown job"))
    }

    fn idle_for(&self, job_id: &str) -> io::Result<Duration> {
        let job = self
            .jobs
            .get(job_id)
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "unknown job"))?;
        let stdout_at = job
            .stdout
            .lock()
            .map_err(|_| io::Error::other("stdout ring poisoned"))?
            .last_output_at_ms;
        let stderr_at = job
            .stderr
            .lock()
            .map_err(|_| io::Error::other("stderr ring poisoned"))?
            .last_output_at_ms;
        Ok(Duration::from_millis(
            now_ms().saturating_sub(stdout_at.max(stderr_at)),
        ))
    }

    pub fn shutdown_all(&mut self) -> usize {
        let ids: Vec<String> = self
            .jobs
            .iter()
            .filter(|(_, job)| job.state == RuntimeState::Running)
            .map(|(job_id, _)| job_id.clone())
            .collect();
        let linked: std::collections::HashSet<String> = ids.iter().cloned().collect();
        let mut cancelled = 0;
        for job_id in &ids {
            if self.cancel(job_id).is_ok() {
                cancelled += 1;
            }
        }
        let now = now_ms();
        let mut task_changed = false;
        for task in &mut self.ledger.snapshot_mut().tasks {
            if task.state == RuntimeState::Running
                && task
                    .job_id
                    .as_ref()
                    .map(|id| linked.contains(id))
                    .unwrap_or(false)
            {
                task.state = RuntimeState::Cancelled;
                task.reason = Some("native_supervisor_shutdown".to_string());
                task.updated_at_ms = now;
                task_changed = true;
            }
        }
        if task_changed {
            let _ = self.ledger.persist();
        }
        cancelled
    }

    #[allow(clippy::too_many_arguments)]
    pub fn record_task(
        &mut self,
        task_id: &str,
        session_id: &str,
        job_id: Option<&str>,
        agent_type: Option<&str>,
        cwd: Option<&str>,
        state: RuntimeState,
        reason: Option<&str>,
    ) -> io::Result<()> {
        let record = crate::runtime::TaskRecord {
            task_id: task_id.to_string(),
            session_id: session_id.to_string(),
            job_id: job_id.map(str::to_string),
            agent_type: agent_type.map(str::to_string),
            cwd: cwd.map(str::to_string),
            state,
            reason: reason.map(str::to_string),
            updated_at_ms: now_ms(),
        };
        let tasks = &mut self.ledger.snapshot_mut().tasks;
        if let Some(index) = tasks.iter().position(|item| item.task_id == record.task_id) {
            tasks[index] = record;
        } else {
            tasks.push(record);
        }
        self.ledger.persist()
    }

    pub fn runtime_snapshot(&self) -> &crate::runtime::RuntimeSnapshot {
        self.ledger.snapshot()
    }

    fn archive_terminal(&mut self, job_id: &str) {
        let terminal = self
            .jobs
            .get(job_id)
            .is_some_and(|job| job.state != RuntimeState::Running);
        if !terminal {
            return;
        }
        if let Some(snapshot) = self.snapshot(job_id) {
            if !self.terminal.contains_key(job_id) {
                self.terminal_order.push_back(job_id.to_string());
            }
            self.terminal.insert(job_id.to_string(), snapshot);
            while self.terminal_order.len() > DEFAULT_TERMINAL_HISTORY {
                if let Some(evicted) = self.terminal_order.pop_front() {
                    self.terminal.remove(&evicted);
                }
            }
        }
        self.jobs.remove(job_id);
    }

    fn persist_job(&mut self, job_id: &str, reason: Option<&str>) -> io::Result<()> {
        let job = self
            .jobs
            .get(job_id)
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "unknown job"))?;
        let record = JobRecord {
            job_id: job.job_id.clone(),
            session_id: job.session_id.clone(),
            pid: Some(job.child.id() as i32),
            pgid: Some(job.pgid),
            state: job.state.clone(),
            exit_code: job.exit_code,
            signal: job.signal.clone(),
            runtime_owner: Some("commanderd".to_string()),
            reason: reason.map(str::to_string),
            updated_at_ms: now_ms(),
        };
        let jobs = &mut self.ledger.snapshot_mut().jobs;
        if let Some(index) = jobs.iter().position(|item| item.job_id == record.job_id) {
            jobs[index] = record;
        } else {
            jobs.push(record);
        }
        self.ledger.persist()
    }
}

fn spawn_reader<R>(mut stream: R, ring: Arc<Mutex<OutputRing>>) -> thread::JoinHandle<()>
where
    R: Read + Send + 'static,
{
    thread::spawn(move || {
        let mut buffer = [0_u8; 8192];
        loop {
            match stream.read(&mut buffer) {
                Ok(0) => break,
                Ok(read) => {
                    if let Ok(mut ring) = ring.lock() {
                        ring.append(&buffer[..read]);
                    } else {
                        break;
                    }
                }
                Err(_) => break,
            }
        }
    })
}

fn apply_exit_status(job: &mut NativeJob, status: ExitStatus) {
    job.exit_code = status.code();
    #[cfg(unix)]
    {
        job.signal = status.signal().map(|signal| signal.to_string());
    }
    job.state = if job.signal.is_some() {
        RuntimeState::Signaled
    } else if status.success() {
        RuntimeState::Exited
    } else {
        RuntimeState::Failed
    };
}

fn kill_group(pgid: i32, signal: i32) -> io::Result<()> {
    #[cfg(unix)]
    {
        let rc = unsafe { libc::kill(-pgid, signal) };
        if rc == 0 {
            return Ok(());
        }
        let error = io::Error::last_os_error();
        if error.raw_os_error() == Some(libc::ESRCH) {
            return Ok(());
        }
        Err(error)
    }
    #[cfg(not(unix))]
    {
        let _ = (pgid, signal);
        Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "process groups require unix",
        ))
    }
}

/// True when any process still belongs to the job's process group (cce85001):
/// termination ownership must outlive the leader's exit. The un-reaped leader
/// pins the pgid while we probe, so the id cannot have been reused yet. A
/// signal-0 kill neither signals nor requires delivery permission to prove
/// existence (EPERM still means the group is alive).
#[cfg(unix)]
fn group_alive(pgid: i32) -> bool {
    let rc = unsafe { libc::kill(-pgid, 0) };
    if rc == 0 {
        return true;
    }
    let error = io::Error::last_os_error();
    error.raw_os_error() != Some(libc::ESRCH)
}

#[cfg(not(unix))]
fn group_alive(_pgid: i32) -> bool {
    false
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

impl Drop for NativeProcessSupervisor {
    fn drop(&mut self) {
        for job in self.jobs.values_mut() {
            if job.state == RuntimeState::Running {
                let _ = kill_group(job.pgid, libc::SIGKILL);
                let _ = job.child.wait();
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::runtime::process_exists;

    /// True once the pid is gone or a zombie: kill(pid, 0) keeps succeeding on
    /// an unreaped zombie, so group-kill assertions must treat zombie state as
    /// terminated.
    fn process_terminated(pid: i32) -> bool {
        if !process_exists(pid) {
            return true;
        }
        fs::read_to_string(format!("/proc/{pid}/stat"))
            .map(|stat| {
                stat.rsplit(") ")
                    .next()
                    .is_some_and(|rest| rest.starts_with('Z'))
            })
            .unwrap_or(false)
    }
    use std::env;
    use std::fs;
    use std::path::PathBuf;

    fn test_path(name: &str) -> PathBuf {
        env::temp_dir().join(format!(
            "commanderd-process-{name}-{}-{}.json",
            std::process::id(),
            now_ms()
        ))
    }

    fn supervisor(name: &str) -> (NativeProcessSupervisor, PathBuf) {
        let path = test_path(name);
        let ledger = RuntimeLedger::load_or_new(&path, "dev_native").unwrap();
        (NativeProcessSupervisor::new("dev_native", ledger), path)
    }

    fn request(job_id: &str, command: &str) -> SpawnRequest {
        SpawnRequest {
            session_id: "ses_native".into(),
            job_id: job_id.into(),
            command: command.into(),
            executable: None,
            args: Vec::new(),
            cwd: "/tmp".into(),
            env: HashMap::new(),
        }
    }

    #[test]
    fn native_run_owns_child_and_persists_exit() {
        let (mut supervisor, path) = supervisor("exit");
        let spawned = supervisor
            .spawn(request("job_exit", "printf native-owned"))
            .unwrap();
        assert!(spawned.pid > 0);
        assert_eq!(spawned.pgid, spawned.pid);
        let result = supervisor
            .wait_for(
                "job_exit",
                WaitPolicy::Exit,
                Duration::from_secs(2),
                None,
                Duration::from_millis(50),
            )
            .unwrap();
        assert_eq!(result.snapshot.state, RuntimeState::Exited);
        assert_eq!(result.snapshot.stdout, "native-owned");
        let ledger = RuntimeLedger::load_or_new(&path, "dev_native").unwrap();
        let job = ledger
            .snapshot()
            .jobs
            .iter()
            .find(|job| job.job_id == "job_exit")
            .unwrap();
        assert_eq!(job.state, RuntimeState::Exited);
        let _ = fs::remove_file(path);
    }

    #[test]
    fn native_run_does_not_source_login_profile() {
        let (mut supervisor, path) = supervisor("no-login-profile");
        let home = env::temp_dir().join(format!(
            "commanderd-profile-home-{}-{}",
            std::process::id(),
            now_ms()
        ));
        fs::create_dir_all(&home).unwrap();
        fs::write(
            home.join(".profile"),
            "export PROFILE_LEAK=from-profile\nprintf profile-loaded >&2\n",
        )
        .unwrap();
        let mut req = request(
            "job_no_login_profile",
            r#"printf '%s' "${PROFILE_LEAK:-clean}""#,
        );
        req.env.insert("HOME".into(), home.display().to_string());
        req.env.insert("PATH".into(), "/usr/bin:/bin".into());
        supervisor.spawn(req).unwrap();
        let result = supervisor
            .wait_for(
                "job_no_login_profile",
                WaitPolicy::Exit,
                Duration::from_secs(2),
                None,
                Duration::from_millis(50),
            )
            .unwrap();
        assert_eq!(result.snapshot.stdout, "clean");
        assert_eq!(result.snapshot.stderr, "");
        let _ = fs::remove_file(path);
        let _ = fs::remove_dir_all(home);
    }

    #[test]
    fn native_stdin_round_trip() {
        let (mut supervisor, path) = supervisor("stdin");
        supervisor
            .spawn(request("job_stdin", "read line; printf 'got:%s' \"$line\""))
            .unwrap();
        supervisor
            .write_stdin("job_stdin", "hello-native\n")
            .unwrap();
        let result = supervisor
            .wait_for(
                "job_stdin",
                WaitPolicy::Exit,
                Duration::from_secs(2),
                None,
                Duration::from_millis(50),
            )
            .unwrap();
        assert_eq!(result.snapshot.stdout, "got:hello-native");
        let _ = fs::remove_file(path);
    }

    #[test]
    fn native_stdin_can_be_closed_to_deliver_eof() {
        let (mut supervisor, path) = supervisor("stdin-eof");
        supervisor.spawn(request("job_stdin_eof", "cat")).unwrap();
        supervisor
            .write_stdin("job_stdin_eof", "hello-eof")
            .unwrap();
        supervisor.close_stdin("job_stdin_eof").unwrap();
        let result = supervisor
            .wait_for(
                "job_stdin_eof",
                WaitPolicy::Exit,
                Duration::from_secs(2),
                None,
                Duration::from_millis(50),
            )
            .unwrap();
        assert_eq!(result.snapshot.state, RuntimeState::Exited);
        assert_eq!(result.snapshot.stdout, "hello-eof");
        let _ = fs::remove_file(path);
    }

    #[test]
    fn regex_wait_returns_while_native_job_keeps_running() {
        let (mut supervisor, path) = supervisor("regex");
        supervisor
            .spawn(request("job_regex", "printf ready; /bin/sleep 2"))
            .unwrap();
        let result = supervisor
            .wait_for(
                "job_regex",
                WaitPolicy::Regex,
                Duration::from_secs(1),
                Some("ready"),
                Duration::from_millis(50),
            )
            .unwrap();
        assert_eq!(result.wait_reason, "regex");
        assert_eq!(result.snapshot.state, RuntimeState::Running);
        let cancelled = supervisor.cancel("job_regex").unwrap();
        assert_eq!(cancelled.state, RuntimeState::Cancelled);
        let _ = fs::remove_file(path);
    }

    #[test]
    fn exit_timeout_cancels_the_process_group() {
        let (mut supervisor, path) = supervisor("timeout");
        supervisor
            .spawn(request("job_timeout", "/bin/sleep 30"))
            .unwrap();
        let result = supervisor
            .wait_for(
                "job_timeout",
                WaitPolicy::Exit,
                Duration::from_millis(80),
                None,
                Duration::from_millis(50),
            )
            .unwrap();
        assert_eq!(result.wait_reason, "timeout");
        assert_eq!(result.snapshot.state, RuntimeState::Cancelled);
        assert!(!process_exists(result.snapshot.pid));
        let _ = fs::remove_file(path);
    }

    #[test]
    fn cancel_kills_nested_child_in_same_process_group() {
        let (mut supervisor, path) = supervisor("group");
        supervisor
            .spawn(request("job_group", "/bin/sleep 30 & echo $!; wait"))
            .unwrap();
        let ready = supervisor
            .wait_for(
                "job_group",
                WaitPolicy::Regex,
                Duration::from_secs(1),
                Some("[0-9]+"),
                Duration::from_millis(50),
            )
            .unwrap();
        let child_pid: i32 = ready.snapshot.stdout.trim().parse().unwrap();
        assert!(process_exists(child_pid));
        supervisor.cancel("job_group").unwrap();
        thread::sleep(Duration::from_millis(50));
        assert!(process_terminated(child_pid));
        let ledger = RuntimeLedger::load_or_new(&path, "dev_native").unwrap();
        let job = ledger
            .snapshot()
            .jobs
            .iter()
            .find(|job| job.job_id == "job_group")
            .unwrap();
        assert_eq!(job.state, RuntimeState::Cancelled);
        let _ = fs::remove_file(path);
    }

    #[test]
    fn exited_leader_does_not_archive_a_live_process_group() {
        let (mut supervisor, path) = supervisor("archive");
        supervisor
            .spawn(request("job_archive", "/bin/sleep 30 & echo $!; exit 0"))
            .unwrap();
        let ready = supervisor
            .wait_for(
                "job_archive",
                WaitPolicy::Regex,
                Duration::from_secs(1),
                Some("[0-9]+"),
                Duration::from_millis(50),
            )
            .unwrap();
        let child_pid: i32 = ready.snapshot.stdout.trim().parse().unwrap();
        let mut state = RuntimeState::Running;
        for _ in 0..40 {
            state = supervisor.refresh("job_archive").unwrap().state;
            if state != RuntimeState::Running {
                break;
            }
            thread::sleep(Duration::from_millis(50));
        }
        assert_eq!(state, RuntimeState::Exited);
        thread::sleep(Duration::from_millis(50));
        assert!(
            process_terminated(child_pid),
            "surviving group member must be killed before the job is archived"
        );
        let _ = fs::remove_file(path);
    }

    #[test]
    fn terminal_jobs_are_evicted_from_the_live_map() {
        let (mut supervisor, path) = supervisor("evict");
        supervisor
            .spawn(request("job_evict", "printf bye"))
            .unwrap();
        let result = supervisor
            .wait_for(
                "job_evict",
                WaitPolicy::Exit,
                Duration::from_secs(2),
                None,
                Duration::from_millis(50),
            )
            .unwrap();
        assert_eq!(result.snapshot.state, RuntimeState::Exited);
        assert!(
            !supervisor.jobs.contains_key("job_evict"),
            "live NativeJob and its rings must be dropped after persist"
        );
        let cached = supervisor.snapshot("job_evict").expect("terminal cache");
        assert_eq!(cached.state, RuntimeState::Exited);
        assert_eq!(cached.stdout, "bye");
        let _ = fs::remove_file(path);
    }

    #[test]
    fn terminal_snapshot_cache_is_bounded_without_allowing_job_id_reuse() {
        let (mut supervisor, path) = supervisor("terminal-bound");
        for index in 0..(DEFAULT_TERMINAL_HISTORY + 1) {
            let job_id = format!("job_terminal_{index}");
            supervisor.spawn(request(&job_id, "true")).unwrap();
            supervisor
                .wait_for(
                    &job_id,
                    WaitPolicy::Exit,
                    Duration::from_secs(2),
                    None,
                    Duration::from_millis(10),
                )
                .unwrap();
        }
        assert_eq!(supervisor.terminal.len(), DEFAULT_TERMINAL_HISTORY);
        assert!(supervisor.snapshot("job_terminal_0").is_none());
        let duplicate = supervisor.spawn(request("job_terminal_0", "true"));
        assert_eq!(duplicate.unwrap_err().kind(), io::ErrorKind::AlreadyExists);
        let _ = fs::remove_file(path);
    }

    #[test]
    fn cancel_does_not_rewrite_an_exited_job() {
        let (mut supervisor, path) = supervisor("cancel-exited");
        supervisor
            .spawn(request("job_done", "printf done"))
            .unwrap();
        let finished = supervisor
            .wait_for(
                "job_done",
                WaitPolicy::Exit,
                Duration::from_secs(2),
                None,
                Duration::from_millis(50),
            )
            .unwrap();
        assert_eq!(finished.snapshot.state, RuntimeState::Exited);
        let after = supervisor.cancel("job_done").unwrap();
        assert_eq!(after.state, RuntimeState::Exited);
        let ledger = RuntimeLedger::load_or_new(&path, "dev_native").unwrap();
        let job = ledger
            .snapshot()
            .jobs
            .iter()
            .find(|job| job.job_id == "job_done")
            .unwrap();
        assert_eq!(job.state, RuntimeState::Exited);
        let _ = fs::remove_file(path);
    }

    #[test]
    fn cancel_refreshes_a_naturally_exited_child_before_signalling() {
        let (mut supervisor, path) = supervisor("cancel-race");
        supervisor
            .spawn(request("job_race_done", "printf done"))
            .unwrap();
        thread::sleep(Duration::from_millis(80));
        let after = supervisor.cancel("job_race_done").unwrap();
        assert_eq!(after.state, RuntimeState::Exited);
        assert_eq!(after.stdout, "done");
        let ledger = RuntimeLedger::load_or_new(&path, "dev_native").unwrap();
        let job = ledger
            .snapshot()
            .jobs
            .iter()
            .find(|job| job.job_id == "job_race_done")
            .unwrap();
        assert_eq!(job.state, RuntimeState::Exited);
        let _ = fs::remove_file(path);
    }
}
