use crate::runtime::{JobRecord, RuntimeLedger, RuntimeState};
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::io::{self, Read, Write};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

#[cfg(unix)]
use std::os::unix::process::{CommandExt, ExitStatusExt};

const DEFAULT_RING_BYTES: usize = 1024 * 1024;
const DEFAULT_TERMINAL_HISTORY: usize = 256;
const OUTPUT_REFRESH_CADENCE: Duration = Duration::from_millis(20);
pub const DEFAULT_DEFERRED_SPAWN_PERSIST_GRACE: Duration = Duration::from_millis(15);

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
    bytes: VecDeque<u8>,
    cursor: u64,
    cap: usize,
    last_output_at_ms: u64,
}

impl OutputRing {
    fn new(cap: usize) -> Self {
        Self {
            bytes: VecDeque::new(),
            cursor: 0,
            cap,
            last_output_at_ms: now_ms(),
        }
    }

    fn append(&mut self, chunk: &[u8]) {
        if chunk.is_empty() {
            return;
        }
        self.cursor = self.cursor.saturating_add(chunk.len() as u64);
        self.last_output_at_ms = now_ms();
        if self.cap == 0 {
            return;
        }
        if chunk.len() >= self.cap {
            self.bytes.clear();
            self.bytes.extend(&chunk[chunk.len() - self.cap..]);
            return;
        }
        let keep = self.cap - chunk.len();
        if self.bytes.len() > keep {
            let drop_len = self.bytes.len() - keep;
            self.bytes.drain(..drop_len);
        }
        self.bytes.extend(chunk);
    }

    fn text(&self) -> String {
        let (first, second) = self.bytes.as_slices();
        if second.is_empty() {
            return String::from_utf8_lossy(first).into_owned();
        }
        let mut out = String::with_capacity(first.len() + second.len());
        let mut boundary = [0u8; 4];
        let mut carry_len = 0usize;
        let mut chunks = first.utf8_chunks().peekable();

        while let Some(chunk) = chunks.next() {
            out.push_str(chunk.valid());
            let invalid = chunk.invalid();
            if !invalid.is_empty() {
                if chunks.peek().is_none() {
                    carry_len = invalid.len();
                    boundary[..carry_len].copy_from_slice(invalid);
                } else {
                    out.push('\u{FFFD}');
                }
            }
        }

        let mut second_rest = second;
        if carry_len > 0 {
            let max_cont = 4 - carry_len;
            let cont_len = second_rest
                .iter()
                .take(max_cont)
                .take_while(|&&b| (b & 0b1100_0000) == 0b1000_0000)
                .count();
            boundary[carry_len..carry_len + cont_len].copy_from_slice(&second_rest[..cont_len]);
            push_utf8_lossy(&mut out, &boundary[..carry_len + cont_len]);
            second_rest = &second_rest[cont_len..];
        }

        push_utf8_lossy(&mut out, second_rest);
        out
    }
}

fn push_utf8_lossy(out: &mut String, bytes: &[u8]) {
    for chunk in bytes.utf8_chunks() {
        out.push_str(chunk.valid());
        if !chunk.invalid().is_empty() {
            out.push('\u{FFFD}');
        }
    }
}

#[derive(Debug, Default)]
struct WaitState {
    output_seq: u64,
    exit_seq: u64,
    active_readers: usize,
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
    notify: Arc<(Mutex<WaitState>, Condvar)>,
    exit_watcher_started: bool,
    started: Instant,
    spawn_persist_deadline: Option<Instant>,
    state: RuntimeState,
    exit_code: Option<i32>,
    signal: Option<String>,
}

const DRAIN_DEADLINE: Duration = Duration::from_millis(500);

impl NativeJob {
    /// Wait for the stdout/stderr reader threads to reach EOF so the terminal
    /// snapshot includes any output the child flushed just before exiting.
    ///
    /// Readers block on `read()` until their pipe reaches EOF. Once the child is
    /// reaped its write ends are closed, so EOF normally arrives immediately. A
    /// surviving grandchild that inherited the pipe could otherwise hold it open
    /// forever, so instead of an unbounded join we wait until all readers finish
    /// or a short deadline elapses, then detach any still-running readers.
    fn drain_readers(&mut self) {
        let (lock, cvar) = &*self.notify;
        let all_done = match lock.lock() {
            Ok(state) => match cvar
                .wait_timeout_while(state, DRAIN_DEADLINE, |state| state.active_readers > 0)
            {
                Ok((guard, _)) => guard.active_readers == 0,
                Err(_) => false,
            },
            Err(_) => false,
        };
        if all_done {
            for reader in self.readers.drain(..) {
                let _ = reader.join();
            }
        } else {
            self.readers.clear();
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
    #[cfg(test)]
    last_wait_refreshes: usize,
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
            #[cfg(test)]
            last_wait_refreshes: 0,
        }
    }

    pub fn spawn(&mut self, request: SpawnRequest) -> io::Result<ProcessSnapshot> {
        self.spawn_internal(request, None)
    }

    pub fn spawn_deferred(
        &mut self,
        request: SpawnRequest,
        grace_window: Duration,
    ) -> io::Result<ProcessSnapshot> {
        self.spawn_internal(request, Some(grace_window))
    }

    pub fn ledger_persist_count(&self) -> u64 {
        self.ledger.persist_count()
    }

    fn spawn_internal(
        &mut self,
        request: SpawnRequest,
        deferred_persist_grace: Option<Duration>,
    ) -> io::Result<ProcessSnapshot> {
        self.ensure_fresh_work_allowed()?;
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
        let stdout_stream = child.stdout.take();
        let stderr_stream = child.stderr.take();
        let active_readers =
            usize::from(stdout_stream.is_some()) + usize::from(stderr_stream.is_some());
        let notify = Arc::new((
            Mutex::new(WaitState {
                output_seq: 0,
                exit_seq: 0,
                active_readers,
            }),
            Condvar::new(),
        ));
        let mut readers = Vec::with_capacity(active_readers);
        if let Some(stream) = stdout_stream {
            readers.push(spawn_reader(
                stream,
                Arc::clone(&stdout),
                Arc::clone(&notify),
            ));
        }
        if let Some(stream) = stderr_stream {
            readers.push(spawn_reader(
                stream,
                Arc::clone(&stderr),
                Arc::clone(&notify),
            ));
        }

        let started = Instant::now();
        let spawn_persist_deadline = deferred_persist_grace
            .filter(|window| !window.is_zero())
            .and_then(|window| started.checked_add(window));
        let job = NativeJob {
            session_id: request.session_id,
            job_id: request.job_id.clone(),
            child,
            pgid,
            stdout,
            stderr,
            readers,
            notify,
            exit_watcher_started: false,
            started,
            spawn_persist_deadline,
            state: RuntimeState::Running,
            exit_code: None,
            signal: None,
        };
        self.jobs.insert(request.job_id.clone(), job);
        if spawn_persist_deadline.is_none() {
            self.persist_job(&request.job_id, None)?;
        }
        self.snapshot(&request.job_id)
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "spawned job missing"))
    }

    pub fn is_running(&self, job_id: &str) -> bool {
        self.jobs
            .get(job_id)
            .is_some_and(|job| job.state.is_running())
    }

    pub fn write_stdin(&mut self, job_id: &str, input: &str) -> io::Result<()> {
        let Some(job) = self.jobs.get_mut(job_id) else {
            if self.terminal.contains_key(job_id) {
                return Err(io::Error::new(io::ErrorKind::BrokenPipe, "stdin closed"));
            }
            return Err(io::Error::new(io::ErrorKind::NotFound, "unknown job"));
        };
        let stdin = job
            .child
            .stdin
            .as_mut()
            .ok_or_else(|| io::Error::new(io::ErrorKind::BrokenPipe, "stdin closed"))?;
        stdin.write_all(input.as_bytes())?;
        stdin.flush()
    }

    pub fn close_stdin(&mut self, job_id: &str) -> io::Result<()> {
        let Some(job) = self.jobs.get_mut(job_id) else {
            if self.terminal.contains_key(job_id) {
                return Ok(());
            }
            return Err(io::Error::new(io::ErrorKind::NotFound, "unknown job"));
        };
        job.child.stdin.take();
        Ok(())
    }

    pub fn refresh(&mut self, job_id: &str) -> io::Result<ProcessSnapshot> {
        self.refresh_with_options(job_id, true)
    }

    pub fn refresh_with_options(
        &mut self,
        job_id: &str,
        include_output: bool,
    ) -> io::Result<ProcessSnapshot> {
        if !self.jobs.contains_key(job_id) {
            return self
                .snapshot_with_options(job_id, include_output)
                .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "unknown job"));
        }
        let exited = if self
            .jobs
            .get(job_id)
            .is_some_and(|job| job.state.is_running())
        {
            self.observe_job_exit(job_id)?
        } else {
            false
        };
        let mut changed = false;
        let mut cleanup_error = None;
        {
            let job = self
                .jobs
                .get_mut(job_id)
                .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "unknown job"))?;
            if job.state == RuntimeState::Running && exited {
                // WNOWAIT leaves the leader unreaped, pinning its PID/PGID
                // while all surviving descendants are signaled. Reap only
                // after successful cleanup; a failure retains ownership.
                match kill_group(job.pgid, libc::SIGKILL).and_then(|()| job.child.wait()) {
                    Ok(status) => {
                        job.drain_readers();
                        apply_exit_status(job, status);
                        job.spawn_persist_deadline = None;
                        changed = true;
                    }
                    Err(error) => cleanup_error = Some(error),
                }
            }
        }
        if let Some(error) = cleanup_error {
            self.mark_cleanup_unverified(job_id, "native_group_cleanup_failed")?;
            return Err(error);
        }
        if changed {
            self.persist_job(job_id, None)?;
            self.archive_terminal(job_id);
        }
        self.snapshot_with_options(job_id, include_output)
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "unknown job"))
    }

    pub fn snapshot(&self, job_id: &str) -> Option<ProcessSnapshot> {
        self.snapshot_with_options(job_id, true)
    }

    pub fn snapshot_with_options(
        &self,
        job_id: &str,
        include_output: bool,
    ) -> Option<ProcessSnapshot> {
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
                stdout: if include_output {
                    stdout.text()
                } else {
                    String::new()
                },
                stderr: if include_output {
                    stderr.text()
                } else {
                    String::new()
                },
                stdout_cursor: stdout.cursor,
                stderr_cursor: stderr.cursor,
            });
        }
        self.terminal.get(job_id).map(|snapshot| {
            if include_output {
                snapshot.clone()
            } else {
                ProcessSnapshot {
                    device_id: snapshot.device_id.clone(),
                    session_id: snapshot.session_id.clone(),
                    job_id: snapshot.job_id.clone(),
                    pid: snapshot.pid,
                    pgid: snapshot.pgid,
                    state: snapshot.state.clone(),
                    exit_code: snapshot.exit_code,
                    signal: snapshot.signal.clone(),
                    stdout: String::new(),
                    stderr: String::new(),
                    stdout_cursor: snapshot.stdout_cursor,
                    stderr_cursor: snapshot.stderr_cursor,
                }
            }
        })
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
        self.observe_job_exit(job_id)?;
        let pgid = self
            .jobs
            .get(job_id)
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "unknown job"))?
            .pgid;
        if let Err(error) = kill_group(pgid, libc::SIGTERM) {
            self.mark_cleanup_unverified(job_id, "native_group_cleanup_failed")?;
            return Err(error);
        }
        thread::sleep(Duration::from_millis(50));
        // A leader may exit during the grace period. Observe without reaping
        // and kill the whole owned group before releasing its PID/PGID.
        self.observe_job_exit(job_id)?;
        if let Err(error) = kill_group(pgid, libc::SIGKILL) {
            self.mark_cleanup_unverified(job_id, "native_group_cleanup_failed")?;
            return Err(error);
        }
        let mut reap_error = None;
        if let Some(job) = self.jobs.get_mut(job_id) {
            // The child could move groups after the binding probe. Its own
            // unreaped PID is still ours, so ensure it was signaled as well.
            match job.child.kill().and_then(|()| job.child.wait()) {
                Ok(exit) => {
                    job.drain_readers();
                    apply_exit_status(job, exit);
                    job.state = RuntimeState::Cancelled;
                }
                Err(error) => reap_error = Some(error),
            }
        }
        if let Some(error) = reap_error {
            self.mark_cleanup_unverified(job_id, "native_job_reap_failed")?;
            return Err(error);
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

        #[cfg(test)]
        {
            self.last_wait_refreshes = 0;
        }
        let mut last_output_refresh: Option<Instant> = None;

        loop {
            let (observed_output_seq, observed_exit_seq) = self
                .jobs
                .get(job_id)
                .and_then(|job| {
                    job.notify
                        .0
                        .lock()
                        .ok()
                        .map(|state| (state.output_seq, state.exit_seq))
                })
                .unwrap_or((0, 0));

            #[cfg(test)]
            {
                self.last_wait_refreshes += 1;
            }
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
                    self.flush_deferred_spawn_persist(job_id)?;
                    return Ok(WaitResult {
                        snapshot,
                        wait_reason: "regex".into(),
                    });
                }
            }

            let idle_elapsed = if policy == WaitPolicy::Idle {
                let elapsed_idle = self.idle_for(job_id)?;
                if elapsed_idle >= idle {
                    self.flush_deferred_spawn_persist(job_id)?;
                    return Ok(WaitResult {
                        snapshot,
                        wait_reason: "idle".into(),
                    });
                }
                Some(elapsed_idle)
            } else {
                None
            };

            let elapsed = self.elapsed(job_id)?;
            if elapsed >= timeout {
                if policy == WaitPolicy::Exit {
                    let snapshot = self.cancel(job_id)?;
                    return Ok(WaitResult {
                        snapshot,
                        wait_reason: "timeout".into(),
                    });
                }
                self.flush_deferred_spawn_persist(job_id)?;
                return Ok(WaitResult {
                    snapshot,
                    wait_reason: "timeout".into(),
                });
            }

            if self
                .jobs
                .get(job_id)
                .and_then(|job| job.spawn_persist_deadline)
                .is_some_and(|persist_deadline| Instant::now() >= persist_deadline)
            {
                self.flush_deferred_spawn_persist(job_id)?;
            }

            let (notify, deadline, persist_deadline) = {
                let job = self
                    .jobs
                    .get_mut(job_id)
                    .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "unknown job"))?;
                if !job.exit_watcher_started {
                    job.exit_watcher_started = true;
                    let pid = i32::try_from(job.child.id())
                        .map_err(|_| io::Error::other("child pid overflows i32"))?;
                    let watcher_notify = Arc::clone(&job.notify);
                    thread::spawn(move || {
                        wait_for_child_exit_nowait(pid);
                        let (lock, cvar) = &*watcher_notify;
                        if let Ok(mut state) = lock.lock() {
                            state.exit_seq = state.exit_seq.wrapping_add(1);
                            cvar.notify_all();
                        }
                    });
                }
                (
                    Arc::clone(&job.notify),
                    job.started.checked_add(timeout),
                    job.spawn_persist_deadline,
                )
            };

            let mut wait_duration = timeout.saturating_sub(elapsed);
            if let Some(elapsed_idle) = idle_elapsed {
                wait_duration = wait_duration.min(idle.saturating_sub(elapsed_idle));
            }
            if let Some(persist_deadline) = persist_deadline {
                wait_duration =
                    wait_duration.min(persist_deadline.saturating_duration_since(Instant::now()));
            }
            if wait_duration.is_zero() {
                continue;
            }
            let (lock, cvar) = &*notify;
            if let Ok(state) = lock.lock() {
                if policy == WaitPolicy::Regex {
                    match cvar.wait_timeout_while(state, wait_duration, |state| {
                        state.exit_seq == observed_exit_seq
                            && state.output_seq == observed_output_seq
                    }) {
                        Ok((state, _))
                            if state.exit_seq == observed_exit_seq
                                && state.output_seq != observed_output_seq =>
                        {
                            let now = Instant::now();
                            if let Some(next_allowed) = last_output_refresh
                                .and_then(|prev| prev.checked_add(OUTPUT_REFRESH_CADENCE))
                            {
                                let mut coalesce = next_allowed.saturating_duration_since(now);
                                if let Some(limit) = deadline {
                                    coalesce = coalesce.min(limit.saturating_duration_since(now));
                                }
                                if !coalesce.is_zero() {
                                    let _ = cvar.wait_timeout_while(state, coalesce, |state| {
                                        state.exit_seq == observed_exit_seq
                                    });
                                }
                            }
                            last_output_refresh = Some(Instant::now());
                        }
                        _ => {}
                    }
                } else {
                    let _ = cvar.wait_timeout_while(state, wait_duration, |state| {
                        state.exit_seq == observed_exit_seq
                    });
                }
            };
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
        let mut outcomes = HashMap::new();
        let mut failed = std::collections::HashSet::new();
        let mut cancelled = 0;
        for job_id in &ids {
            match self.cancel(job_id) {
                Ok(snapshot) => {
                    cancelled += usize::from(snapshot.state == RuntimeState::Cancelled);
                    outcomes.insert(job_id.clone(), snapshot.state);
                }
                Err(_) => {
                    failed.insert(job_id.clone());
                    if let Some(job) = self
                        .ledger
                        .snapshot_mut()
                        .jobs
                        .iter_mut()
                        .find(|job| job.job_id == *job_id)
                    {
                        job.cleanup_pending = true;
                        job.reason = Some("native_supervisor_shutdown_cleanup_unverified".into());
                        job.updated_at_ms = now_ms();
                    }
                }
            }
        }
        let now = now_ms();
        let mut task_changed = false;
        for task in &mut self.ledger.snapshot_mut().tasks {
            if !task.state.is_running() {
                continue;
            }
            let Some(job_id) = task.job_id.as_ref() else {
                continue;
            };
            if let Some(state) = outcomes.get(job_id) {
                task.state = state.clone();
                task.reason = Some(
                    if *state == RuntimeState::Cancelled {
                        "native_supervisor_shutdown"
                    } else {
                        "native_supervisor_shutdown_job_terminal"
                    }
                    .to_string(),
                );
                task.updated_at_ms = now;
                task_changed = true;
            } else if failed.contains(job_id) {
                task.state = RuntimeState::Lost;
                task.reason = Some("native_supervisor_shutdown_cleanup_unverified".into());
                task.updated_at_ms = now;
                task_changed = true;
            }
        }
        if task_changed || !failed.is_empty() {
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
        if state.is_running() {
            self.ensure_fresh_work_allowed()?;
        }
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

    fn ensure_fresh_work_allowed(&self) -> io::Result<()> {
        let unowned_running = self.ledger.snapshot().jobs.iter().any(|job| {
            job.runtime_owner.as_deref() == Some("commanderd")
                && job.state.is_running()
                && !self.jobs.contains_key(&job.job_id)
        });
        if self.ledger.native_cleanup_pending_count() != 0 || unowned_running {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "native_cleanup_pending: new work blocked; inspect runtime and complete operator cleanup",
            ));
        }
        Ok(())
    }

    fn observe_job_exit(&mut self, job_id: &str) -> io::Result<bool> {
        let job = self
            .jobs
            .get(job_id)
            .ok_or_else(|| io::Error::new(io::ErrorKind::NotFound, "unknown job"))?;
        let result = owned_child_exited(&job.child, job.pgid);
        if result.is_err() {
            self.mark_cleanup_unverified(job_id, "native_child_ownership_unverified")?;
        }
        result
    }

    // Ownership was already verified for this job, but group cleanup or the
    // reap failed (EPERM after a descendant changed credentials, or a failed
    // wait). Survivors may still exist, so quarantine the record through the
    // same marker path as observe_job_exit before the original error returns:
    // a caller that only sees the error must not find the job still `running`
    // with `cleanup_pending: false` and therefore treat new work as allowed.
    fn flush_deferred_spawn_persist(&mut self, job_id: &str) -> io::Result<()> {
        let needs_persist = self
            .jobs
            .get(job_id)
            .is_some_and(|job| job.spawn_persist_deadline.is_some());
        if needs_persist {
            self.persist_job(job_id, None)?;
            if let Some(job) = self.jobs.get_mut(job_id) {
                job.spawn_persist_deadline = None;
            }
        }
        Ok(())
    }

    fn mark_cleanup_unverified(&mut self, job_id: &str, reason: &str) -> io::Result<()> {
        let existing_index = self
            .ledger
            .snapshot()
            .jobs
            .iter()
            .position(|record| record.job_id == job_id);
        if let Some(index) = existing_index {
            let record = &mut self.ledger.snapshot_mut().jobs[index];
            record.cleanup_pending = true;
            record.reason = Some(reason.to_string());
            record.updated_at_ms = now_ms();
        } else if let Some(job) = self.jobs.get(job_id) {
            let record = JobRecord {
                job_id: job.job_id.clone(),
                session_id: job.session_id.clone(),
                pid: Some(job.child.id() as i32),
                pgid: Some(job.pgid),
                state: job.state.clone(),
                exit_code: job.exit_code,
                signal: job.signal.clone(),
                runtime_owner: Some("commanderd".to_string()),
                cleanup_pending: true,
                reason: Some(reason.to_string()),
                updated_at_ms: now_ms(),
            };
            self.ledger.snapshot_mut().jobs.push(record);
        }
        if let Some(job) = self.jobs.get_mut(job_id) {
            job.spawn_persist_deadline = None;
        }
        self.ledger.persist()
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
        // A quarantine is durable until an operator records an acknowledgement.
        // observe_job_exit and the cleanup-failure paths set the marker while the
        // job stays in `self.jobs` as Running; replacing the whole record here
        // must not clear it (the Node writer keeps a prior `true` marker too).
        let cleanup_pending = self
            .ledger
            .snapshot()
            .jobs
            .iter()
            .any(|item| item.job_id == job.job_id && item.cleanup_pending);
        let record = JobRecord {
            job_id: job.job_id.clone(),
            session_id: job.session_id.clone(),
            pid: Some(job.child.id() as i32),
            pgid: Some(job.pgid),
            state: job.state.clone(),
            exit_code: job.exit_code,
            signal: job.signal.clone(),
            runtime_owner: Some("commanderd".to_string()),
            cleanup_pending,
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

struct ReaderExitGuard {
    notify: Arc<(Mutex<WaitState>, Condvar)>,
}

impl Drop for ReaderExitGuard {
    fn drop(&mut self) {
        let (lock, cvar) = &*self.notify;
        if let Ok(mut state) = lock.lock() {
            state.active_readers = state.active_readers.saturating_sub(1);
            state.output_seq = state.output_seq.wrapping_add(1);
            cvar.notify_all();
        }
    }
}

fn spawn_reader<R>(
    mut stream: R,
    ring: Arc<Mutex<OutputRing>>,
    notify: Arc<(Mutex<WaitState>, Condvar)>,
) -> thread::JoinHandle<()>
where
    R: Read + Send + 'static,
{
    thread::spawn(move || {
        let _guard = ReaderExitGuard {
            notify: Arc::clone(&notify),
        };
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
                    let (lock, cvar) = &*notify;
                    if let Ok(mut state) = lock.lock() {
                        state.output_seq = state.output_seq.wrapping_add(1);
                        cvar.notify_all();
                    }
                }
                Err(_) => break,
            }
        }
    })
}

#[cfg(unix)]
pub(crate) fn wait_for_child_exit_nowait(pid: i32) {
    let Ok(wait_pid) = libc::id_t::try_from(pid) else {
        return;
    };
    if wait_pid == 0 {
        return;
    }
    loop {
        let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
        let rc = unsafe {
            libc::waitid(
                libc::P_PID,
                wait_pid,
                &mut info,
                libc::WEXITED | libc::WNOWAIT,
            )
        };
        if rc == 0 {
            return;
        }
        let error = io::Error::last_os_error();
        if error.kind() != io::ErrorKind::Interrupted {
            return;
        }
    }
}

#[cfg(not(unix))]
pub(crate) fn wait_for_child_exit_nowait(_pid: i32) {}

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
    if pgid <= 1 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "invalid owned process group",
        ));
    }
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

/// Prove this is still our unreaped child without releasing its process ID.
/// Only this supervisor owns/waits these Child handles. WNOWAIT also keeps an
/// exited leader waitable until group cleanup finishes. ECHILD (including an
/// unexpectedly reaped child) is an error, never permission to signal a PGID.
fn owned_child_exited(child: &Child, pgid: i32) -> io::Result<bool> {
    if pgid <= 1 || child.id() != pgid as u32 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "child does not pin the process group",
        ));
    }
    loop {
        // POSIX WNOHANG may return without writing siginfo when no child exited.
        let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
        let rc = unsafe {
            libc::waitid(
                libc::P_PID,
                child.id() as libc::id_t,
                &mut info,
                libc::WEXITED | libc::WNOHANG | libc::WNOWAIT,
            )
        };
        if rc == 0 {
            let observed = unsafe { info.si_pid() };
            let current_group = unsafe { libc::getpgid(child.id() as libc::pid_t) };
            if current_group == -1 {
                return Err(io::Error::last_os_error());
            }
            if current_group != pgid {
                return Err(io::Error::new(
                    io::ErrorKind::PermissionDenied,
                    "owned child moved outside its recorded process group",
                ));
            }
            return if observed == 0 {
                Ok(false)
            } else if observed == pgid {
                Ok(true)
            } else {
                Err(io::Error::new(
                    io::ErrorKind::InvalidData,
                    "waitid returned an unexpected child",
                ))
            };
        }
        let error = io::Error::last_os_error();
        if error.kind() != io::ErrorKind::Interrupted {
            return Err(error);
        }
    }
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
            if job.state == RuntimeState::Running
                && owned_child_exited(&job.child, job.pgid).is_ok()
                && kill_group(job.pgid, libc::SIGKILL).is_ok()
                && job.child.kill().is_ok()
            {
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
    fn exit_observation_keeps_the_child_waitable_until_cleanup() {
        let mut command = Command::new("/bin/true");
        unsafe {
            command.pre_exec(|| {
                if libc::setpgid(0, 0) == -1 {
                    return Err(io::Error::last_os_error());
                }
                Ok(())
            });
        }
        let mut child = command.spawn().unwrap();
        let pgid = child.id() as i32;
        let deadline = Instant::now() + Duration::from_secs(2);
        while !owned_child_exited(&child, pgid).unwrap() {
            assert!(Instant::now() < deadline, "owned child did not exit");
            thread::sleep(Duration::from_millis(5));
        }
        // Repeated observation must not reap: both probes still see the exit.
        assert!(owned_child_exited(&child, pgid).unwrap());
        assert!(owned_child_exited(&child, pgid).unwrap());
        kill_group(pgid, libc::SIGKILL).unwrap();
        assert!(child.wait().unwrap().success());
        assert_eq!(
            owned_child_exited(&child, pgid).unwrap_err().raw_os_error(),
            Some(libc::ECHILD)
        );
    }

    #[test]
    fn a_waitable_child_in_another_group_does_not_authorize_a_group_signal() {
        struct Fixture(Child);
        impl Drop for Fixture {
            fn drop(&mut self) {
                let _ = self.0.kill();
                let _ = self.0.wait();
            }
        }
        let spawn = |group: i32| {
            let mut command = Command::new("/bin/sleep");
            command.arg("30");
            unsafe {
                command.pre_exec(move || {
                    if libc::setpgid(0, group) == -1 {
                        return Err(io::Error::last_os_error());
                    }
                    Ok(())
                });
            }
            Fixture(command.spawn().unwrap())
        };
        // Both groups/children belong to this fixture, never the test runner.
        let mut anchor = spawn(0);
        let mut moved = spawn(anchor.0.id() as i32);
        let error = owned_child_exited(&moved.0, moved.0.id() as i32).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::PermissionDenied);
        assert!(anchor.0.try_wait().unwrap().is_none());
        assert!(moved.0.try_wait().unwrap().is_none());
    }

    #[test]
    fn a_cleanup_marker_survives_record_updates_and_blocks_new_work() {
        let (mut supervisor, path) = supervisor("cleanup-marker");
        supervisor
            .spawn(request("job_marked", "/bin/sleep 30"))
            .unwrap();
        // observe_job_exit and the group-cleanup failure paths set this marker
        // while the job is still `running` in self.jobs.
        supervisor
            .mark_cleanup_unverified("job_marked", "native_group_cleanup_failed")
            .unwrap();
        // A later refresh/cancel that rewrites the whole record must not clear
        // the quarantine the marker represents.
        supervisor
            .persist_job("job_marked", Some("refreshed"))
            .unwrap();
        let record = &supervisor.runtime_snapshot().jobs[0];
        assert_eq!(record.job_id, "job_marked");
        assert_eq!(record.state, RuntimeState::Running);
        assert!(record.cleanup_pending);
        assert_eq!(record.reason.as_deref(), Some("refreshed"));
        let error = supervisor
            .spawn(request("job_blocked", "true"))
            .unwrap_err();
        assert!(error.to_string().starts_with("native_cleanup_pending:"));
        let reloaded = RuntimeLedger::load_or_new(&path, "dev_native").unwrap();
        assert_eq!(reloaded.native_cleanup_pending_count(), 1);
        drop(supervisor);
        fs::remove_file(path).unwrap();
    }

    #[test]
    fn an_unexpectedly_reaped_child_blocks_new_work() {
        let (mut supervisor, path) = supervisor("ownership-lost");
        supervisor
            .spawn(request("job_reaped", "/bin/sleep 30"))
            .unwrap();
        supervisor
            .record_task(
                "task_reaped",
                "ses_native",
                Some("job_reaped"),
                None,
                None,
                RuntimeState::Running,
                None,
            )
            .unwrap();
        let job = supervisor.jobs.get_mut("job_reaped").unwrap();
        // Simulate a foreign waiter without ever targeting another process.
        kill_group(job.pgid, libc::SIGKILL).unwrap();
        job.child.wait().unwrap();
        assert_eq!(
            supervisor.refresh("job_reaped").unwrap_err().raw_os_error(),
            Some(libc::ECHILD)
        );
        let snapshot = supervisor.runtime_snapshot();
        assert!(snapshot.jobs[0].cleanup_pending);
        assert_eq!(
            snapshot.jobs[0].reason.as_deref(),
            Some("native_child_ownership_unverified")
        );
        let error = supervisor.spawn(request("new_job", "true")).unwrap_err();
        assert!(error.to_string().starts_with("native_cleanup_pending:"));
        assert_eq!(supervisor.shutdown_all(), 0);
        assert_eq!(
            supervisor.runtime_snapshot().tasks[0].state,
            RuntimeState::Lost
        );
        assert_eq!(
            supervisor.runtime_snapshot().tasks[0].reason.as_deref(),
            Some("native_supervisor_shutdown_cleanup_unverified")
        );
        let reloaded = RuntimeLedger::load_or_new(&path, "dev_native").unwrap();
        assert_eq!(reloaded.native_cleanup_pending_count(), 1);
        drop(supervisor); // Drop must also refuse an unowned PGID.
        fs::remove_file(path).unwrap();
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

#[cfg(test)]
#[path = "process_tests.rs"]
mod extra_tests;
