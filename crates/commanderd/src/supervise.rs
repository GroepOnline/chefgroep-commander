use crate::process::{NativeProcessSupervisor, ProcessSnapshot, SpawnRequest};
use crate::runtime::{NativeOrphanSummary, RuntimeLedger, RuntimeSnapshot, RuntimeState};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::io::{self, BufRead, Write};
use std::path::PathBuf;
use std::sync::mpsc::{self, Sender};
use std::thread;

#[derive(Debug, Deserialize)]
struct SupervisorRequest {
    id: Value,
    action: String,
    session_id: Option<String>,
    job_id: Option<String>,
    task_id: Option<String>,
    agent_type: Option<String>,
    command: Option<String>,
    executable: Option<String>,
    #[serde(default)]
    args: Vec<String>,
    cwd: Option<String>,
    #[serde(default)]
    env: HashMap<String, String>,
    input: Option<String>,
    state: Option<RuntimeState>,
    reason: Option<String>,
    include_output: Option<bool>,
}

#[derive(Debug, Serialize)]
struct SupervisorResponse {
    id: Value,
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    snapshot: Option<ProcessSnapshot>,
    #[serde(skip_serializing_if = "Option::is_none")]
    runtime: Option<RuntimeSnapshot>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cancelled_jobs: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

#[derive(Debug, Serialize)]
struct ReadyEvent {
    // Transport readiness only: reconcile.cleanup_pending can still prohibit
    // all new work while runtime inspection and terminal task updates remain.
    event: &'static str,
    device_id: String,
    reconcile: NativeOrphanSummary,
    events: &'static [&'static str],
}

#[derive(Debug, Serialize)]
struct JobExitEvent {
    event: &'static str,
    job_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    snapshot: Option<ProcessSnapshot>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
}

impl JobExitEvent {
    fn snapshot(job_id: String, snapshot: ProcessSnapshot) -> Self {
        Self {
            event: "job_exit",
            job_id,
            snapshot: Some(snapshot),
            error: None,
        }
    }

    fn error(job_id: String, error: String) -> Self {
        Self {
            event: "job_exit",
            job_id,
            snapshot: None,
            error: Some(error),
        }
    }
}

enum LoopEvent {
    StdinLine(io::Result<String>),
    StdinEof,
    ChildExited { job_id: String },
}

struct RequestOutcome {
    response: SupervisorResponse,
    spawned: Option<(String, i32)>,
    exit_event: Option<JobExitEvent>,
}

impl RequestOutcome {
    fn response_only(response: SupervisorResponse) -> Self {
        Self {
            response,
            spawned: None,
            exit_event: None,
        }
    }
}

pub fn run_stdio(state_path: PathBuf, device_id: String) -> io::Result<()> {
    let mut ledger = RuntimeLedger::load_or_new(state_path, &device_id)?;
    let reconcile = ledger.reconcile_native_orphans();
    ledger.persist_if_dirty()?;
    let mut supervisor = NativeProcessSupervisor::new(&device_id, ledger);

    let stdout = io::stdout();
    let mut output = stdout.lock();
    write_json_line(
        &mut output,
        &ReadyEvent {
            event: "ready",
            device_id: device_id.clone(),
            reconcile,
            events: &["job_exit"],
        },
    )?;

    let (tx, rx) = mpsc::channel::<LoopEvent>();
    let stdin_tx = tx.clone();
    thread::spawn(move || {
        let stdin = io::stdin();
        for line in stdin.lock().lines() {
            let is_err = line.is_err();
            if stdin_tx.send(LoopEvent::StdinLine(line)).is_err() {
                break;
            }
            if is_err {
                break;
            }
        }
        let _ = stdin_tx.send(LoopEvent::StdinEof);
    });

    let mut shut_down = false;
    let mut loop_err: Option<io::Error> = None;

    while let Ok(event) = rx.recv() {
        match event {
            LoopEvent::StdinEof => break,
            LoopEvent::StdinLine(Err(err)) => {
                loop_err = Some(err);
                break;
            }
            LoopEvent::StdinLine(Ok(line)) => {
                if line.trim().is_empty() {
                    continue;
                }
                let parsed = serde_json::from_str::<SupervisorRequest>(&line);
                let is_shutdown = matches!(&parsed, Ok(req) if req.action == "shutdown");
                let outcome = match parsed {
                    Ok(request) => handle_request(&mut supervisor, request),
                    Err(error) => RequestOutcome::response_only(SupervisorResponse {
                        id: Value::Null,
                        ok: false,
                        snapshot: None,
                        runtime: None,
                        cancelled_jobs: None,
                        error: Some(format!("invalid request: {error}")),
                    }),
                };
                // handle_request already completed shutdown, even if the peer drops its reply.
                shut_down = is_shutdown;
                if let Err(err) = write_json_line(&mut output, &outcome.response) {
                    loop_err = Some(err);
                    break;
                }
                if shut_down {
                    break;
                }
                if let Some((job_id, pid)) = outcome.spawned {
                    spawn_exit_watcher(job_id, pid, tx.clone());
                }
                if let Some(exit_event) = outcome.exit_event {
                    if let Err(err) = write_json_line(&mut output, &exit_event) {
                        loop_err = Some(err);
                        break;
                    }
                }
            }
            LoopEvent::ChildExited { job_id } => {
                if !supervisor.is_running(&job_id) {
                    continue;
                }
                let exit_event = match supervisor.refresh(&job_id) {
                    Ok(snapshot) if snapshot.state != RuntimeState::Running => {
                        Some(JobExitEvent::snapshot(job_id, snapshot))
                    }
                    Ok(_) => None,
                    Err(err) => Some(JobExitEvent::error(job_id, err.to_string())),
                };
                if let Some(exit_event) = exit_event {
                    if let Err(err) = write_json_line(&mut output, &exit_event) {
                        loop_err = Some(err);
                        break;
                    }
                }
            }
        }
    }

    if !shut_down {
        supervisor.shutdown_all();
    }
    match loop_err {
        Some(err) => Err(err),
        None => Ok(()),
    }
}

fn spawn_exit_watcher(job_id: String, pid: i32, tx: Sender<LoopEvent>) {
    thread::spawn(move || {
        wait_for_child_exit_nowait(pid);
        let _ = tx.send(LoopEvent::ChildExited { job_id });
    });
}

#[cfg(unix)]
fn wait_for_child_exit_nowait(pid: i32) {
    if pid <= 0 {
        return;
    }
    loop {
        let mut info: libc::siginfo_t = unsafe { std::mem::zeroed() };
        let rc = unsafe {
            libc::waitid(
                libc::P_PID,
                pid as libc::id_t,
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
fn wait_for_child_exit_nowait(_pid: i32) {}

fn handle_request(
    supervisor: &mut NativeProcessSupervisor,
    request: SupervisorRequest,
) -> RequestOutcome {
    let id = request.id.clone();
    let action = request.action.as_str();
    let was_running = request
        .job_id
        .as_deref()
        .is_some_and(|job_id| supervisor.is_running(job_id));
    let result = match action {
        "spawn" => spawn(supervisor, &request).map(ResponsePayload::Snapshot),
        "snapshot" => required(&request.job_id, "job_id")
            .and_then(|job_id| {
                supervisor.refresh_with_options(job_id, request.include_output.unwrap_or(true))
            })
            .map(ResponsePayload::Snapshot),
        "cancel" => required(&request.job_id, "job_id")
            .and_then(|job_id| supervisor.cancel(job_id))
            .map(ResponsePayload::Snapshot),
        "stdin" => required(&request.job_id, "job_id").and_then(|job_id| {
            supervisor.write_stdin(job_id, request.input.as_deref().unwrap_or(""))?;
            supervisor.refresh(job_id).map(ResponsePayload::Snapshot)
        }),
        "stdin_close" => required(&request.job_id, "job_id").and_then(|job_id| {
            supervisor.close_stdin(job_id)?;
            supervisor.refresh(job_id).map(ResponsePayload::Snapshot)
        }),
        "task" => record_task(supervisor, &request).map(|_| ResponsePayload::Runtime),
        "runtime" => Ok(ResponsePayload::Runtime),
        "shutdown" => Ok(ResponsePayload::Cancelled(supervisor.shutdown_all())),
        other => Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("unknown supervisor action {other}"),
        )),
    };

    match result {
        Ok(ResponsePayload::Snapshot(snapshot)) => {
            let spawned = if action == "spawn" {
                Some((snapshot.job_id.clone(), snapshot.pid))
            } else {
                None
            };
            let exit_event = if was_running && snapshot.state != RuntimeState::Running {
                let event_snapshot =
                    if action == "snapshot" && request.include_output == Some(false) {
                        supervisor
                            .snapshot(&snapshot.job_id)
                            .unwrap_or_else(|| snapshot.clone())
                    } else {
                        snapshot.clone()
                    };
                Some(JobExitEvent::snapshot(
                    snapshot.job_id.clone(),
                    event_snapshot,
                ))
            } else {
                None
            };
            RequestOutcome {
                response: SupervisorResponse {
                    id,
                    ok: true,
                    snapshot: Some(snapshot),
                    runtime: None,
                    cancelled_jobs: None,
                    error: None,
                },
                spawned,
                exit_event,
            }
        }
        Ok(ResponsePayload::Runtime) => RequestOutcome::response_only(SupervisorResponse {
            id,
            ok: true,
            snapshot: None,
            runtime: Some(supervisor.runtime_snapshot().clone()),
            cancelled_jobs: None,
            error: None,
        }),
        Ok(ResponsePayload::Cancelled(count)) => {
            RequestOutcome::response_only(SupervisorResponse {
                id,
                ok: true,
                snapshot: None,
                runtime: None,
                cancelled_jobs: Some(count),
                error: None,
            })
        }
        Err(error) => RequestOutcome::response_only(SupervisorResponse {
            id,
            ok: false,
            snapshot: None,
            runtime: None,
            cancelled_jobs: None,
            error: Some(error.to_string()),
        }),
    }
}

enum ResponsePayload {
    Snapshot(ProcessSnapshot),
    Runtime,
    Cancelled(usize),
}

fn spawn(
    supervisor: &mut NativeProcessSupervisor,
    request: &SupervisorRequest,
) -> io::Result<ProcessSnapshot> {
    let session_id = required(&request.session_id, "session_id")?.to_string();
    let job_id = required(&request.job_id, "job_id")?.to_string();
    let cwd = required(&request.cwd, "cwd")?.to_string();
    let command = request.command.clone().unwrap_or_default();
    if request.executable.is_none() && command.is_empty() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            "spawn requires command or executable",
        ));
    }
    supervisor.spawn(SpawnRequest {
        session_id,
        job_id,
        command,
        executable: request.executable.clone(),
        args: request.args.clone(),
        cwd,
        env: request.env.clone(),
    })
}

fn record_task(
    supervisor: &mut NativeProcessSupervisor,
    request: &SupervisorRequest,
) -> io::Result<()> {
    let task_id = required(&request.task_id, "task_id")?;
    let session_id = required(&request.session_id, "session_id")?;
    let state = request
        .state
        .clone()
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "state is required"))?;
    supervisor.record_task(
        task_id,
        session_id,
        request.job_id.as_deref(),
        request.agent_type.as_deref(),
        request.cwd.as_deref(),
        state,
        request.reason.as_deref(),
    )
}

fn required<'a>(value: &'a Option<String>, name: &str) -> io::Result<&'a str> {
    value
        .as_deref()
        .filter(|value| !value.is_empty())
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, format!("{name} is required")))
}

fn write_json_line<T: Serialize>(writer: &mut impl Write, value: &T) -> io::Result<()> {
    serde_json::to_writer(&mut *writer, value)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?;
    writer.write_all(b"\n")?;
    writer.flush()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::env;
    use std::fs;
    use std::thread;
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

    fn test_state_path(name: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        env::temp_dir().join(format!(
            "commanderd-supervise-{name}-{}-{nanos}.json",
            std::process::id()
        ))
    }

    #[test]
    fn snapshot_request_respects_optional_include_output_flag() {
        let path = test_state_path("include-output");
        let ledger = RuntimeLedger::load_or_new(&path, "dev_supervise").unwrap();
        let mut supervisor = NativeProcessSupervisor::new("dev_supervise", ledger);

        let spawn_req: SupervisorRequest = serde_json::from_str(
            r#"{
                "id": "1",
                "action": "spawn",
                "session_id": "ses_1",
                "job_id": "job_supervise_meta",
                "command": "printf super-out; printf super-err >&2; IFS= read -r _ || true",
                "cwd": "/tmp"
            }"#,
        )
        .unwrap();
        assert!(handle_request(&mut supervisor, spawn_req).response.ok);

        let deadline = Instant::now() + Duration::from_secs(2);
        let mut running_snap;
        loop {
            let req: SupervisorRequest = serde_json::from_str(
                r#"{
                    "id": "2",
                    "action": "snapshot",
                    "job_id": "job_supervise_meta",
                    "include_output": false
                }"#,
            )
            .unwrap();
            let resp = handle_request(&mut supervisor, req).response;
            assert!(resp.ok);
            running_snap = resp.snapshot.unwrap();
            if running_snap.stdout_cursor >= 9 && running_snap.stderr_cursor >= 9 {
                break;
            }
            assert!(
                Instant::now() < deadline,
                "output cursors did not drain in time"
            );
            thread::sleep(Duration::from_millis(10));
        }

        assert_eq!(running_snap.state, RuntimeState::Running);
        assert_eq!(running_snap.stdout, "");
        assert_eq!(running_snap.stderr, "");
        assert_eq!(running_snap.stdout_cursor, 9);
        assert_eq!(running_snap.stderr_cursor, 9);

        let close_req: SupervisorRequest = serde_json::from_str(
            r#"{
                "id": "3",
                "action": "stdin_close",
                "job_id": "job_supervise_meta"
            }"#,
        )
        .unwrap();
        assert!(handle_request(&mut supervisor, close_req).response.ok);

        let mut meta_snap;
        loop {
            let req: SupervisorRequest = serde_json::from_str(
                r#"{
                    "id": "4",
                    "action": "snapshot",
                    "job_id": "job_supervise_meta",
                    "include_output": false
                }"#,
            )
            .unwrap();
            let resp = handle_request(&mut supervisor, req).response;
            assert!(resp.ok);
            meta_snap = resp.snapshot.unwrap();
            if meta_snap.state != RuntimeState::Running {
                break;
            }
            assert!(Instant::now() < deadline, "job did not exit in time");
            thread::sleep(Duration::from_millis(10));
        }

        assert_eq!(meta_snap.state, RuntimeState::Exited);
        assert_eq!(meta_snap.exit_code, Some(0));
        assert_eq!(meta_snap.stdout, "");
        assert_eq!(meta_snap.stderr, "");
        assert_eq!(meta_snap.stdout_cursor, 9);
        assert_eq!(meta_snap.stderr_cursor, 9);

        let full_req: SupervisorRequest = serde_json::from_str(
            r#"{
                "id": "5",
                "action": "snapshot",
                "job_id": "job_supervise_meta"
            }"#,
        )
        .unwrap();
        let full_resp = handle_request(&mut supervisor, full_req).response;
        assert!(full_resp.ok);
        let full_snap = full_resp.snapshot.unwrap();
        assert_eq!(full_snap.stdout, "super-out");
        assert_eq!(full_snap.stderr, "super-err");
        assert_eq!(full_snap.stdout_cursor, 9);
        assert_eq!(full_snap.stderr_cursor, 9);

        let _ = fs::remove_file(path);
    }
}
