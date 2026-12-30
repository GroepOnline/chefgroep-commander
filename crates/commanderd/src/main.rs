#[cfg(unix)]
use commanderd::process::{NativeProcessSupervisor, SpawnRequest, WaitPolicy};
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
    supervisor.spawn(SpawnRequest {
        session_id: input.session_id,
        job_id: input.job_id.clone(),
        command: input.command,
        executable: input.executable,
        args: input.args,
        cwd: input.cwd,
        env: input.env,
    })?;
    if let Some(stdin) = input.stdin.as_deref() {
        supervisor.write_stdin(&input.job_id, stdin)?;
    }
    supervisor.close_stdin(&input.job_id)?;
    let result = supervisor.wait_for(
        &input.job_id,
        wait,
        Duration::from_millis(input.timeout_ms.unwrap_or(10_000)),
        None,
        Duration::from_millis(200),
    )?;
    let output = RunJsonOutput {
        snapshot: result.snapshot,
        wait_reason: result.wait_reason,
        duration_ms: started.elapsed().as_millis() as u64,
    };
    println!("{}", serde_json::to_string(&output)?);
    Ok(())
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
