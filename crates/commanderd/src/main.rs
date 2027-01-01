#[cfg(unix)]
use commanderd::process::{
    NativeProcessSupervisor, SpawnRequest, WaitPolicy, DEFAULT_DEFERRED_SPAWN_PERSIST_GRACE,
};
use commanderd::runtime::RuntimeLedger;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::env;
use std::error::Error;
use std::io::{self, Read};
use std::path::PathBuf;
use std::time::{Duration, Instant};

#[derive(Serialize)]
struct ReconcileOutput {
    device_id: String,
    state_path: String,
    summary: commanderd::runtime::ReconcileSummary,
}

#[cfg(unix)]
#[derive(Deserialize)]
struct RunJsonInput {
    state_path: String,
    device_id: String,
    session_id: String,
    job_id: String,
    #[serde(default)]
    command: String,
    executable: Option<String>,
    #[serde(default)]
    args: Vec<String>,
    stdin: Option<String>,
    cwd: String,
    #[serde(default)]
    env: HashMap<String, String>,
    timeout_ms: Option<u64>,
    wait: Option<String>,
}

#[cfg(unix)]
#[derive(Serialize)]
struct RunJsonOutput {
    snapshot: commanderd::process::ProcessSnapshot,
    wait_reason: String,
    duration_ms: u64,
}

fn main() {
    if let Err(error) = run() {
        eprintln!("commanderd: {error}");
        std::process::exit(2);
    }
}

fn run() -> Result<(), Box<dyn Error>> {
    let args: Vec<String> = env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("reconcile") => reconcile(&args[1..]),
        Some("search-json") => search_json(),
        #[cfg(unix)]
        Some("run-json") => run_json(),
        #[cfg(unix)]
        Some("supervise-json") => supervise_json(&args[1..]),
        _ => Err(usage().into()),
    }
}

fn search_json() -> Result<(), Box<dyn Error>> {
    let mut raw = String::new();
    io::stdin().read_to_string(&mut raw)?;
    let input: commanderd::search::SearchRequest = serde_json::from_str(&raw)?;
    let output = commanderd::search::NativeSearchEngine::search(&input)?;
    println!("{}", serde_json::to_string(&output)?);
    Ok(())
}

fn reconcile(args: &[String]) -> Result<(), Box<dyn Error>> {
    let state = flag_value(args, "--state").ok_or_else(usage)?;
    let device_id = flag_value(args, "--device").ok_or_else(usage)?;
    let path = PathBuf::from(state);
    let mut ledger = RuntimeLedger::load_or_new(&path, &device_id)?;
    let summary = ledger.reconcile();
    ledger.persist_if_dirty()?;
    let output = ReconcileOutput {
        device_id,
        state_path: path.display().to_string(),
        summary,
    };
    println!("{}", serde_json::to_string(&output)?);
    Ok(())
}

#[cfg(unix)]
fn run_json() -> Result<(), Box<dyn Error>> {
    let mut raw = String::new();
    io::stdin().read_to_string(&mut raw)?;
    let input: RunJsonInput = serde_json::from_str(&raw)?;
    let (output, _supervisor) = execute_run_json(input)?;
    println!("{}", serde_json::to_string(&output)?);
    Ok(())
}

#[cfg(unix)]
fn execute_run_json(
    input: RunJsonInput,
) -> Result<(RunJsonOutput, NativeProcessSupervisor), Box<dyn Error>> {
    let wait = match input.wait.as_deref().unwrap_or("exit") {
        "exit" => WaitPolicy::Exit,
        other => {
            return Err(format!("run-json currently supports wait=exit only, got {other}").into())
        }
    };
    let mut ledger =
        RuntimeLedger::load_or_new(PathBuf::from(&input.state_path), &input.device_id)?;
    ledger.reconcile_native_orphans();
    ledger.persist_if_dirty()?;
    let mut supervisor = NativeProcessSupervisor::new(&input.device_id, ledger);
    let started = Instant::now();
    if input.executable.is_none() && input.command.is_empty() {
        return Err("run-json requires command or executable".into());
    }
    supervisor.spawn_deferred(
        SpawnRequest {
            session_id: input.session_id,
            job_id: input.job_id.clone(),
            command: input.command,
            executable: input.executable,
            args: input.args,
            cwd: input.cwd,
            env: input.env,
        },
        DEFAULT_DEFERRED_SPAWN_PERSIST_GRACE,
    )?;
    if let Err(error) = input
        .stdin
        .as_deref()
        .map_or(Ok(()), |stdin| supervisor.write_stdin(&input.job_id, stdin))
    {
        return Err(handle_run_json_error(&mut supervisor, &input.job_id, error));
    }
    if let Err(error) = supervisor.close_stdin(&input.job_id) {
        return Err(handle_run_json_error(&mut supervisor, &input.job_id, error));
    }
    let result = match supervisor.wait_for(
        &input.job_id,
        wait,
        Duration::from_millis(input.timeout_ms.unwrap_or(10_000)),
        None,
        Duration::from_millis(200),
    ) {
        Ok(result) => result,
        Err(error) => {
            return Err(handle_run_json_error(&mut supervisor, &input.job_id, error));
        }
    };
    let output = RunJsonOutput {
        snapshot: result.snapshot,
        wait_reason: result.wait_reason,
        duration_ms: started.elapsed().as_millis() as u64,
    };
    Ok((output, supervisor))
}

#[cfg(unix)]
fn handle_run_json_error(
    supervisor: &mut NativeProcessSupervisor,
    job_id: &str,
    error: io::Error,
) -> Box<dyn Error> {
    if let Err(flush_error) = supervisor.flush_deferred_spawn_persist(job_id) {
        let cleanup_note = match supervisor.terminate_unpersisted_job(job_id) {
            Ok(()) => "unpersisted child terminated".to_string(),
            Err(cleanup_error) => format!("unpersisted child cleanup failed: {cleanup_error}"),
        };
        return format!(
            "{error}; failed to persist deferred spawn record: {flush_error} ({cleanup_note})"
        )
        .into();
    }
    error.into()
}

#[cfg(unix)]
fn supervise_json(args: &[String]) -> Result<(), Box<dyn Error>> {
    let state = flag_value(args, "--state").ok_or_else(usage)?;
    let device_id = flag_value(args, "--device").ok_or_else(usage)?;
    commanderd::supervise::run_stdio(PathBuf::from(state), device_id)?;
    Ok(())
}

fn flag_value(args: &[String], flag: &str) -> Option<String> {
    args.windows(2)
        .find(|pair| pair[0] == flag)
        .map(|pair| pair[1].clone())
}

fn usage() -> String {
    "usage: commanderd search-json < request.json | commanderd reconcile --state <runtime.json> --device <device_id> | commanderd run-json < request.json | commanderd supervise-json --state <runtime.json> --device <device_id>".to_string()
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use commanderd::runtime::RuntimeState;
    use std::fs;
    use std::thread;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn unique_temp_path(name: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        env::temp_dir().join(format!(
            "commanderd-main-{name}-{}-{nanos}.json",
            std::process::id()
        ))
    }

    fn run_json_input(
        state_path: &std::path::Path,
        suffix: &str,
        command: String,
        executable: Option<&str>,
        stdin: Option<String>,
    ) -> RunJsonInput {
        RunJsonInput {
            state_path: state_path.display().to_string(),
            device_id: format!("dev_run_json_{suffix}"),
            session_id: format!("ses_{suffix}"),
            job_id: format!("job_run_json_{suffix}"),
            command,
            executable: executable.map(str::to_string),
            args: Vec::new(),
            stdin,
            cwd: "/tmp".into(),
            env: HashMap::new(),
            timeout_ms: Some(5_000),
            wait: Some("exit".into()),
        }
    }

    #[test]
    fn run_json_fast_exit_persists_once_with_exited_state() {
        let state_path = unique_temp_path("run-json-fast");
        let input = run_json_input(&state_path, "fast", String::new(), Some("/bin/true"), None);

        let (output, supervisor) = execute_run_json(input).unwrap();
        assert_eq!(output.wait_reason, "exit");
        assert_eq!(output.snapshot.state, RuntimeState::Exited);
        assert_eq!(output.snapshot.exit_code, Some(0));
        assert_eq!(supervisor.ledger_persist_count(), 1);

        let ledger = RuntimeLedger::load_or_new(&state_path, "dev_run_json_fast").unwrap();
        let record = ledger
            .snapshot()
            .jobs
            .iter()
            .find(|job| job.job_id == "job_run_json_fast")
            .unwrap();
        assert_eq!(record.state, RuntimeState::Exited);
        assert_eq!(record.exit_code, Some(0));
        assert_eq!(record.runtime_owner.as_deref(), Some("commanderd"));
        let _ = fs::remove_file(state_path);
    }

    #[test]
    fn run_json_slow_job_persists_running_after_grace_window_then_exited() {
        let state_path = unique_temp_path("run-json-slow");
        let sentinel = unique_temp_path("run-json-slow-sentinel");
        let _ = fs::remove_file(&sentinel);

        let watch_path = state_path.clone();
        let watch_sentinel = sentinel.clone();
        let watcher = thread::spawn(move || {
            let deadline = Instant::now() + Duration::from_secs(2);
            while Instant::now() < deadline {
                let saw_running = RuntimeLedger::load_or_new(&watch_path, "dev_run_json_slow")
                    .ok()
                    .is_some_and(|ledger| {
                        ledger.snapshot().jobs.iter().any(|job| {
                            job.job_id == "job_run_json_slow"
                                && job.state == RuntimeState::Running
                                && job.runtime_owner.as_deref() == Some("commanderd")
                        })
                    });
                if saw_running {
                    fs::write(&watch_sentinel, b"go").unwrap();
                    return true;
                }
                thread::sleep(Duration::from_millis(5));
            }
            let _ = fs::write(&watch_sentinel, b"timeout");
            false
        });

        let command = format!(
            "while [ ! -f '{}' ]; do /bin/sleep 0.01; done",
            sentinel.display()
        );
        let input = run_json_input(&state_path, "slow", command, None, None);

        let (output, supervisor) = execute_run_json(input).unwrap();
        assert!(watcher.join().unwrap());
        assert_eq!(output.wait_reason, "exit");
        assert_eq!(output.snapshot.state, RuntimeState::Exited);
        assert_eq!(output.snapshot.exit_code, Some(0));
        assert_eq!(supervisor.ledger_persist_count(), 2);

        let ledger = RuntimeLedger::load_or_new(&state_path, "dev_run_json_slow").unwrap();
        let record = ledger
            .snapshot()
            .jobs
            .iter()
            .find(|job| job.job_id == "job_run_json_slow")
            .unwrap();
        assert_eq!(record.state, RuntimeState::Exited);
        let _ = fs::remove_file(sentinel);
        let _ = fs::remove_file(state_path);
    }

    #[test]
    fn run_json_stdin_error_flushes_deferred_spawn_persistence() {
        let state_path = unique_temp_path("run-json-stdin-err");
        let sentinel = unique_temp_path("run-json-stdin-err-sentinel");
        let _ = fs::remove_file(&sentinel);

        let command = format!(
            "exec 0<&-; i=0; while [ ! -f '{0}' ] && [ $i -lt 200 ]; do /bin/sleep 0.01; i=$((i+1)); done; rm -f '{0}'",
            sentinel.display()
        );
        let input = run_json_input(
            &state_path,
            "stdin_err",
            command,
            None,
            Some("x".repeat(256 * 1024)),
        );

        assert!(execute_run_json(input).is_err());

        let ledger = RuntimeLedger::load_or_new(&state_path, "dev_run_json_stdin_err").unwrap();
        let record = ledger
            .snapshot()
            .jobs
            .iter()
            .find(|job| job.job_id == "job_run_json_stdin_err")
            .expect("stdin error path must flush deferred Running record to runtime ledger");
        assert_eq!(record.state, RuntimeState::Running);
        assert_eq!(record.runtime_owner.as_deref(), Some("commanderd"));

        let _ = fs::write(&sentinel, b"done");
        let _ = fs::remove_file(state_path);
    }

    #[test]
    fn run_json_stdin_error_kills_child_and_surfaces_error_when_flush_fails() {
        let test_dir = unique_temp_path("run-json-flush-fail-dir");
        fs::create_dir_all(&test_dir).unwrap();
        let state_path = test_dir.join("runtime.json");
        let pid_path = test_dir.join("child.pid");

        let command = format!(
            "printf '%s' \"$$\" > '{pid}'; mkdir -p '{state}'; exec 0<&-; i=0; while [ $i -lt 200 ]; do /bin/sleep 0.05; i=$((i+1)); done",
            pid = pid_path.display(),
            state = state_path.display(),
        );
        let input = run_json_input(
            &state_path,
            "flush_fail",
            command,
            None,
            Some("x".repeat(256 * 1024)),
        );

        let error = match execute_run_json(input) {
            Ok(_) => panic!("expected stdin/flush failure"),
            Err(error) => error,
        };
        let message = error.to_string();
        assert!(message.contains("failed to persist deferred spawn record"));
        assert!(message.contains("unpersisted child terminated"));

        let pid: i32 = fs::read_to_string(&pid_path)
            .unwrap()
            .trim()
            .parse()
            .unwrap();
        assert_eq!(unsafe { libc::kill(pid, 0) }, -1);
        assert_eq!(io::Error::last_os_error().raw_os_error(), Some(libc::ESRCH));
        let _ = fs::remove_dir_all(&test_dir);
    }
}
