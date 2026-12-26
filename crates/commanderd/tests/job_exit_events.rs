#![cfg(unix)]

use serde_json::{json, Value};
use std::collections::HashMap;
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

struct OwnedChild(Child);

impl Drop for OwnedChild {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

struct Directory(PathBuf);

impl Drop for Directory {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn temp_dir(prefix: &str) -> Directory {
    let dir = Directory(std::env::temp_dir().join(format!(
        "commanderd-{prefix}-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    )));
    fs::create_dir_all(&dir.0).unwrap();
    dir
}

struct SupervisorClient {
    child: OwnedChild,
    input: Option<ChildStdin>,
    lines: Receiver<Value>,
}

impl SupervisorClient {
    fn start(state_path: &Path) -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_commanderd"))
            .args(["supervise-json", "--state"])
            .arg(state_path)
            .args(["--device", "dev_events"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .unwrap();
        let input = child.stdin.take();
        let stdout = child.stdout.take().unwrap();
        let (send, lines) = mpsc::channel();
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines() {
                let Ok(line) = line else { break };
                let value: Value = serde_json::from_str(&line)
                    .expect("commanderd stdout must emit valid, non-interleaved JSON lines");
                if send.send(value).is_err() {
                    break;
                }
            }
        });
        Self {
            child: OwnedChild(child),
            input,
            lines,
        }
    }

    fn read(&self, timeout: Duration) -> Value {
        self.lines
            .recv_timeout(timeout)
            .expect("expected message from commanderd within timeout")
    }

    fn send(&mut self, value: Value) {
        let input = self.input.as_mut().unwrap();
        serde_json::to_writer(&mut *input, &value).unwrap();
        input.write_all(b"\n").unwrap();
        input.flush().unwrap();
    }

    fn close_and_wait(mut self) {
        self.input.take();
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            if let Some(status) = self.child.0.try_wait().unwrap() {
                assert!(status.success(), "commanderd exited with {status:?}");
                break;
            }
            assert!(Instant::now() < deadline, "commanderd did not exit on EOF");
            thread::sleep(Duration::from_millis(5));
        }
    }
}

#[test]
fn streams_job_exit_event_without_snapshot_polling() {
    let dir = temp_dir("exit-stream");
    let mut client = SupervisorClient::start(&dir.0.join("runtime.json"));
    let ready = client.read(Duration::from_secs(5));
    assert_eq!(ready["event"], "ready");
    assert_eq!(ready["events"], json!(["job_exit"]));

    client.send(json!({
        "id": 1,
        "action": "spawn",
        "session_id": "ses_1",
        "job_id": "job_stream_1",
        "command": "printf 'out-payload'; printf 'err-payload' >&2; sleep 0.05",
        "cwd": dir.0,
        "env": { "PATH": "/usr/bin:/bin" }
    }));

    let spawn_resp = client.read(Duration::from_secs(5));
    assert_eq!(spawn_resp["id"], 1);
    assert_eq!(spawn_resp["ok"], true);
    assert_eq!(spawn_resp["snapshot"]["state"], "running");

    // Never send a `snapshot` request; commanderd must push `job_exit` automatically.
    let exit_event = client.read(Duration::from_secs(5));
    assert_eq!(exit_event["event"], "job_exit");
    assert_eq!(exit_event["job_id"], "job_stream_1");
    assert_eq!(exit_event["snapshot"]["state"], "exited");
    assert_eq!(exit_event["snapshot"]["exit_code"], 0);
    assert_eq!(exit_event["snapshot"]["stdout"], "out-payload");
    assert_eq!(exit_event["snapshot"]["stderr"], "err-payload");

    client.close_and_wait();
}

#[test]
fn concurrent_jobs_emit_clean_uninterleaved_exit_events() {
    let dir = temp_dir("exit-concurrent");
    let mut client = SupervisorClient::start(&dir.0.join("runtime.json"));
    let ready = client.read(Duration::from_secs(5));
    assert_eq!(ready["event"], "ready");

    let count = 6;
    for i in 0..count {
        client.send(json!({
            "id": i + 1,
            "action": "spawn",
            "session_id": "ses_conc",
            "job_id": format!("job_conc_{i}"),
            "command": format!("printf 'payload-{i}'; exit {}", i % 2),
            "cwd": dir.0,
            "env": { "PATH": "/usr/bin:/bin" }
        }));
    }

    let mut responses = 0;
    let mut exits: HashMap<String, Value> = HashMap::new();
    let deadline = Instant::now() + Duration::from_secs(10);
    while responses < count || exits.len() < count {
        assert!(
            Instant::now() < deadline,
            "timed out waiting for concurrent exits"
        );
        let msg = client.read(Duration::from_secs(5));
        if msg.get("event").and_then(Value::as_str) == Some("job_exit") {
            let job_id = msg["job_id"].as_str().unwrap().to_string();
            assert!(
                exits.insert(job_id.clone(), msg).is_none(),
                "duplicate job_exit for {job_id}"
            );
        } else {
            assert_eq!(msg["ok"], true);
            responses += 1;
        }
    }

    for i in 0..count {
        let job_id = format!("job_conc_{i}");
        let event = &exits[&job_id];
        assert_eq!(event["snapshot"]["stdout"], format!("payload-{i}"));
        assert_eq!(event["snapshot"]["exit_code"], i % 2);
    }

    client.close_and_wait();
}

#[test]
fn fast_exit_before_stdin_close_returns_terminal_snapshot() {
    let dir = temp_dir("fast-exit-stdin");
    let mut client = SupervisorClient::start(&dir.0.join("runtime.json"));
    let _ready = client.read(Duration::from_secs(5));

    client.send(json!({
        "id": 1,
        "action": "spawn",
        "session_id": "ses_fast",
        "job_id": "job_fast",
        "executable": "/bin/true",
        "cwd": dir.0
    }));
    let spawn_resp = client.read(Duration::from_secs(5));
    assert_eq!(spawn_resp["id"], 1);
    assert_eq!(spawn_resp["ok"], true);

    // Wait for the background watcher to reap and emit job_exit BEFORE stdin_close arrives.
    let exit_event = client.read(Duration::from_secs(5));
    assert_eq!(exit_event["event"], "job_exit");
    assert_eq!(exit_event["job_id"], "job_fast");
    assert_eq!(exit_event["snapshot"]["state"], "exited");

    // stdin_close must remain idempotent even after archival.
    client.send(json!({
        "id": 2,
        "action": "stdin_close",
        "job_id": "job_fast"
    }));
    let close_resp = client.read(Duration::from_secs(5));
    assert_eq!(close_resp["id"], 2);
    assert_eq!(close_resp["ok"], true);
    assert_eq!(close_resp["snapshot"]["state"], "exited");

    client.close_and_wait();
}

#[test]
fn stdin_eof_terminates_active_children_without_deadlock() {
    let dir = temp_dir("eof-cleanup");
    let mut client = SupervisorClient::start(&dir.0.join("runtime.json"));
    let _ready = client.read(Duration::from_secs(5));

    client.send(json!({
        "id": 1,
        "action": "spawn",
        "session_id": "ses_eof",
        "job_id": "job_sleeper",
        "executable": "/bin/sleep",
        "args": ["30"],
        "cwd": dir.0
    }));
    let spawn_resp = client.read(Duration::from_secs(5));
    assert_eq!(spawn_resp["ok"], true);

    // Closing stdin must terminate the sleeper and exit commanderd promptly.
    client.close_and_wait();
}
