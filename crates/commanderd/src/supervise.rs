use crate::process::{NativeProcessSupervisor, ProcessSnapshot, SpawnRequest};
use crate::runtime::{NativeOrphanSummary, RuntimeLedger, RuntimeSnapshot, RuntimeState};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::io::{self, BufRead, Write};
use std::path::PathBuf;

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
}

pub fn run_stdio(state_path: PathBuf, device_id: String) -> io::Result<()> {
    let mut ledger = RuntimeLedger::load_or_new(state_path, &device_id)?;
    let reconcile = ledger.reconcile_native_orphans();
    ledger.persist()?;
    let mut supervisor = NativeProcessSupervisor::new(&device_id, ledger);

    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut output = stdout.lock();
    write_json_line(
        &mut output,
        &ReadyEvent {
            event: "ready",
            device_id: device_id.clone(),
            reconcile,
        },
    )?;

    let mut shut_down = false;
    let mut loop_err: Option<io::Error> = None;

    for line in stdin.lock().lines() {
        let line = match line {
            Ok(line) => line,
            Err(err) => {
                loop_err = Some(err);
                break;
            }
        };
        if line.trim().is_empty() {
            continue;
        }
        let parsed = serde_json::from_str::<SupervisorRequest>(&line);
        let is_shutdown = matches!(&parsed, Ok(req) if req.action == "shutdown");
        let response = match parsed {
            Ok(request) => handle_request(&mut supervisor, request),
            Err(error) => SupervisorResponse {
                id: Value::Null,
                ok: false,
                snapshot: None,
                runtime: None,
                cancelled_jobs: None,
                error: Some(format!("invalid request: {error}")),
            },
        };
        // handle_request already completed shutdown, even if the peer drops its reply.
        shut_down = is_shutdown;
        if let Err(err) = write_json_line(&mut output, &response) {
            loop_err = Some(err);
            break;
        }
        if shut_down {
            break;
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

fn handle_request(
    supervisor: &mut NativeProcessSupervisor,
    request: SupervisorRequest,
) -> SupervisorResponse {
    let id = request.id.clone();
    let result = match request.action.as_str() {
        "spawn" => spawn(supervisor, &request).map(ResponsePayload::Snapshot),
        "snapshot" => required(&request.job_id, "job_id")
            .and_then(|job_id| supervisor.refresh(job_id))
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
        Ok(ResponsePayload::Snapshot(snapshot)) => SupervisorResponse {
            id,
            ok: true,
            snapshot: Some(snapshot),
            runtime: None,
            cancelled_jobs: None,
            error: None,
        },
        Ok(ResponsePayload::Runtime) => SupervisorResponse {
            id,
            ok: true,
            snapshot: None,
            runtime: Some(supervisor.runtime_snapshot().clone()),
            cancelled_jobs: None,
            error: None,
        },
        Ok(ResponsePayload::Cancelled(count)) => SupervisorResponse {
            id,
            ok: true,
            snapshot: None,
            runtime: None,
            cancelled_jobs: Some(count),
            error: None,
        },
        Err(error) => SupervisorResponse {
            id,
            ok: false,
            snapshot: None,
            runtime: None,
            cancelled_jobs: None,
            error: Some(error.to_string()),
        },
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
