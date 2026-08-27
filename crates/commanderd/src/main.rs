use commanderd::runtime::RuntimeLedger;
use serde::Serialize;
use std::env;
use std::error::Error;
use std::path::PathBuf;

#[derive(Serialize)]
struct ReconcileOutput {
    device_id: String,
    state_path: String,
    summary: commanderd::runtime::ReconcileSummary,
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
        _ => Err(usage().into()),
    }
}

fn reconcile(args: &[String]) -> Result<(), Box<dyn Error>> {
    let state = flag_value(args, "--state").ok_or_else(usage)?;
    let device_id = flag_value(args, "--device").ok_or_else(usage)?;
    let path = PathBuf::from(state);
    let mut ledger = RuntimeLedger::load_or_new(&path, &device_id)?;
    let summary = ledger.reconcile();
    ledger.persist()?;
    let output = ReconcileOutput {
        device_id,
        state_path: path.display().to_string(),
        summary,
    };
    println!("{}", serde_json::to_string(&output)?);
    Ok(())
}

fn flag_value(args: &[String], flag: &str) -> Option<String> {
    args.windows(2)
        .find(|pair| pair[0] == flag)
        .map(|pair| pair[1].clone())
}

fn usage() -> String {
    "usage: commanderd reconcile --state <runtime.json> --device <device_id>".to_string()
}
