#![cfg(unix)]

use commanderd::runtime::{RuntimeLedger, RuntimeState};
use serde_json::{json, Value};
use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::os::unix::process::CommandExt;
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

struct Client {
    child: OwnedChild,
    input: Option<ChildStdin>,
    lines: Receiver<Value>,
}

impl Client {
    fn start(path: &Path) -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_commanderd"))
            .args(["supervise-json", "--state"])
            .arg(path)
            .args(["--device", "dev_quarantine"])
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
                let Ok(value) = serde_json::from_str(&line) else {
                    break;
                };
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

    fn read(&self) -> Value {
        self.lines
            .recv_timeout(Duration::from_secs(5))
            .expect("bounded supervisor response")
    }

    fn request(&mut self, value: Value) -> Value {
        let input = self.input.as_mut().unwrap();
        serde_json::to_writer(&mut *input, &value).unwrap();
        input.write_all(b"\n").unwrap();
        input.flush().unwrap();
        self.read()
    }

    fn finish(mut self) {
        self.input.take();
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            if let Some(status) = self.child.0.try_wait().unwrap() {
                assert!(status.success());
                break;
            }
            assert!(Instant::now() < deadline, "supervisor did not shut down");
            thread::sleep(Duration::from_millis(5));
        }
    }
}

struct Directory(PathBuf);
impl Drop for Directory {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn startup_quarantine_persists_and_blocks_fresh_work() {
    let dir = Directory(std::env::temp_dir().join(format!(
            "commanderd-quarantine-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        )));
    fs::create_dir(&dir.0).unwrap();
    let path = dir.0.join("runtime.json");
    let mut sleeper = Command::new("/bin/sleep");
    sleeper.arg("30");
    unsafe {
        sleeper.pre_exec(|| {
            if libc::setpgid(0, 0) == -1 {
                return Err(std::io::Error::last_os_error());
            }
            Ok(())
        });
    }
    // This test-owned group is foreign to commanderd. Never target our own PGID.
    let mut foreign = OwnedChild(sleeper.spawn().unwrap());
    let pid = foreign.0.id();
    let legacy = json!({
        "schema_version": chefgroep_commander_protocol::SCHEMA_VERSION,
        "device_id": "dev_quarantine", "sessions": [],
        "jobs": [{"job_id":"old", "session_id":"ses", "pid":pid, "pgid":pid,
            "state":"running", "exit_code":null, "signal":null,
            "runtime_owner":"commanderd", "reason":null, "updated_at_ms":1}],
        "tasks": [{"task_id":"old_task", "session_id":"ses", "job_id":"old",
            "state":"running", "reason":null, "updated_at_ms":1}]
    });
    fs::write(&path, serde_json::to_vec(&legacy).unwrap()).unwrap();

    for restart in 0..3 {
        let mut client = Client::start(&path);
        let ready = client.read();
        assert_eq!(ready["event"], "ready");
        assert_eq!(ready["reconcile"]["jobs_lost"], usize::from(restart == 0));
        assert_eq!(ready["reconcile"]["cleanup_pending"], 1);
        assert_eq!(ready["reconcile"]["process_groups_killed"], 0);
        // The persistent state must already be observable at the ready boundary.
        let persisted = RuntimeLedger::load_or_new(&path, "dev_quarantine").unwrap();
        assert_eq!(persisted.snapshot().jobs[0].state, RuntimeState::Lost);
        assert!(persisted.snapshot().jobs[0].cleanup_pending);
        assert_eq!(persisted.snapshot().tasks[0].state, RuntimeState::Lost);

        let runtime = client.request(json!({"id":1,"action":"runtime"}));
        assert_eq!(runtime["ok"], true);
        assert_eq!(runtime["runtime"]["jobs"][0]["cleanup_pending"], true);
        let spawned = client.request(json!({"id":2,"action":"spawn",
            "session_id":"ses","job_id":"new","executable":"/bin/true","cwd":dir.0}));
        assert_eq!(spawned["ok"], false);
        assert!(spawned["error"]
            .as_str()
            .unwrap()
            .starts_with("native_cleanup_pending:"));
        let task = client.request(json!({"id":3,"action":"task","task_id":"new_task",
            "session_id":"ses","state":"running"}));
        assert_eq!(task["ok"], false);
        let terminal = client.request(json!({"id":4,"action":"task","task_id":"old_task",
            "session_id":"ses","job_id":"old","state":"lost","reason":"operator inspected"}));
        assert_eq!(terminal["ok"], true);
        let shutdown = client.request(json!({"id":5,"action":"shutdown"}));
        assert_eq!(shutdown["cancelled_jobs"], 0);
        client.finish();
        assert!(
            foreign.0.try_wait().unwrap().is_none(),
            "historical group was signaled"
        );
    }

    // The single-run entry point must not bypass persistent quarantine either.
    let mut single = OwnedChild(
        Command::new(env!("CARGO_BIN_EXE_commanderd"))
            .arg("run-json")
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap(),
    );
    let input = json!({"state_path":path,"device_id":"dev_quarantine","session_id":"ses",
        "job_id":"single","executable":"/bin/true","cwd":dir.0});
    serde_json::to_writer(single.0.stdin.take().unwrap(), &input).unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if let Some(status) = single.0.try_wait().unwrap() {
            assert_eq!(status.code(), Some(2));
            break;
        }
        assert!(
            Instant::now() < deadline,
            "run-json did not reject quarantine"
        );
        thread::sleep(Duration::from_millis(5));
    }
    let error = std::io::read_to_string(single.0.stderr.take().unwrap()).unwrap();
    assert!(error.contains("native_cleanup_pending:"));
    assert!(foreign.0.try_wait().unwrap().is_none());

    // Simulate the documented offline operator repair only after actual cleanup
    // of a process whose identity this fixture independently owns.
    foreign.0.kill().unwrap();
    foreign.0.wait().unwrap();
    let mut repaired = RuntimeLedger::load_or_new(&path, "dev_quarantine").unwrap();
    repaired.snapshot_mut().jobs[0].cleanup_pending = false;
    repaired.snapshot_mut().jobs[0].reason = Some("operator_cleanup_verified_fixture".into());
    repaired.persist().unwrap();
    let mut client = Client::start(&path);
    assert_eq!(client.read()["reconcile"]["cleanup_pending"], 0);
    assert_eq!(
        client.request(json!({"id":6,"action":"spawn","session_id":"ses",
        "job_id":"after_cleanup","executable":"/bin/true","cwd":dir.0}))["ok"],
        true
    );
    client.finish();
}

#[test]
fn shutdown_acknowledgement_ends_the_protocol_before_the_next_request() {
    let dir = Directory(std::env::temp_dir().join(format!(
        "commander-shutdown-{}-{}",
        std::process::id(),
        SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()
    )));
    fs::create_dir_all(&dir.0).unwrap();
    let mut client = Client::start(&dir.0.join("state.json"));
    assert_eq!(client.read()["event"], "ready");
    client
        .input
        .as_mut()
        .unwrap()
        .write_all(b"{\"id\":1,\"action\":\"shutdown\"}\n{\"id\":2,\"action\":\"runtime\"}\n")
        .unwrap();
    let response = client.read();
    assert_eq!(response["id"], 1);
    assert_eq!(response["ok"], true);
    assert!(matches!(
        client.lines.recv_timeout(Duration::from_secs(5)),
        Err(mpsc::RecvTimeoutError::Disconnected)
    ));
    client.finish();
}

#[test]
fn clean_reconcile_and_supervise_startups_skip_writing_ledger() {
    let dir = Directory(std::env::temp_dir().join(format!(
        "commanderd-clean-startup-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    )));
    fs::create_dir(&dir.0).unwrap();
    let missing_path = dir.0.join("missing-runtime.json");

    // Clean reconcile on a non-existent ledger must not create the file.
    let output = Command::new(env!("CARGO_BIN_EXE_commanderd"))
        .args(["reconcile", "--state"])
        .arg(&missing_path)
        .args(["--device", "dev_quarantine"])
        .output()
        .unwrap();
    assert!(output.status.success(), "reconcile failed: {output:?}");
    assert!(
        !missing_path.exists(),
        "clean reconcile unexpectedly created ledger file"
    );

    // Clean supervise-json on a non-existent ledger must not create the file.
    let mut client = Client::start(&missing_path);
    let ready = client.read();
    assert_eq!(ready["event"], "ready");
    assert_eq!(ready["reconcile"]["jobs_lost"], 0);
    assert_eq!(ready["reconcile"]["cleanup_pending"], 0);
    assert!(
        !missing_path.exists(),
        "clean supervise-json unexpectedly created ledger file"
    );
    let shutdown = client.request(json!({"id": 1, "action": "shutdown"}));
    assert_eq!(shutdown["ok"], true);
    client.finish();
    assert!(!missing_path.exists());

    // Clean existing ledger (compact JSON without trailing newline) must remain
    // byte-for-byte untouched across reconcile and supervise-json startups.
    let clean_path = dir.0.join("clean-runtime.json");
    let compact_bytes = serde_json::to_vec(&json!({
        "schema_version": chefgroep_commander_protocol::SCHEMA_VERSION,
        "device_id": "dev_quarantine",
        "sessions": [],
        "jobs": [{
            "job_id": "done_job",
            "session_id": "ses",
            "pid": 12345,
            "pgid": 12345,
            "state": "exited",
            "exit_code": 0,
            "signal": null,
            "runtime_owner": "commanderd",
            "reason": null,
            "updated_at_ms": 1
        }],
        "tasks": []
    }))
    .unwrap();
    fs::write(&clean_path, &compact_bytes).unwrap();

    let output = Command::new(env!("CARGO_BIN_EXE_commanderd"))
        .args(["reconcile", "--state"])
        .arg(&clean_path)
        .args(["--device", "dev_quarantine"])
        .output()
        .unwrap();
    assert!(output.status.success());
    assert_eq!(
        fs::read(&clean_path).unwrap(),
        compact_bytes,
        "clean reconcile rewrote an already-clean ledger"
    );

    let mut client = Client::start(&clean_path);
    assert_eq!(client.read()["event"], "ready");
    assert_eq!(
        fs::read(&clean_path).unwrap(),
        compact_bytes,
        "clean supervise-json rewrote an already-clean ledger"
    );
    let shutdown = client.request(json!({"id": 2, "action": "shutdown"}));
    assert_eq!(shutdown["ok"], true);
    client.finish();
    assert_eq!(fs::read(&clean_path).unwrap(), compact_bytes);
}

#[test]
fn legacy_lost_upgrade_persists_before_ready_event() {
    let dir = Directory(std::env::temp_dir().join(format!(
        "commanderd-legacy-upgrade-{}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    )));
    fs::create_dir(&dir.0).unwrap();
    let path = dir.0.join("runtime.json");
    let legacy = json!({
        "schema_version": chefgroep_commander_protocol::SCHEMA_VERSION,
        "device_id": "dev_quarantine",
        "sessions": [],
        "jobs": [{
            "job_id": "legacy_lost",
            "session_id": "ses",
            "pid": 99999,
            "pgid": 99999,
            "state": "lost",
            "exit_code": null,
            "signal": null,
            "runtime_owner": "commanderd",
            "reason": "native_owner_restart_not_reattachable",
            "updated_at_ms": 1
        }],
        "tasks": []
    });
    fs::write(&path, serde_json::to_vec(&legacy).unwrap()).unwrap();

    let mut client = Client::start(&path);
    let ready = client.read();
    assert_eq!(ready["event"], "ready");
    assert_eq!(ready["reconcile"]["jobs_lost"], 0);
    assert_eq!(ready["reconcile"]["cleanup_pending"], 1);

    // Upgraded quarantine must already be persisted to disk at the ready boundary.
    let persisted = RuntimeLedger::load_or_new(&path, "dev_quarantine").unwrap();
    assert!(persisted.snapshot().jobs[0].cleanup_pending);
    assert_eq!(
        persisted.snapshot().jobs[0].reason.as_deref(),
        Some("native_owner_restart_cleanup_unverified")
    );

    let spawned = client.request(json!({
        "id": 1,
        "action": "spawn",
        "session_id": "ses",
        "job_id": "blocked_job",
        "executable": "/bin/true",
        "cwd": dir.0
    }));
    assert_eq!(spawned["ok"], false);
    assert!(spawned["error"]
        .as_str()
        .unwrap()
        .starts_with("native_cleanup_pending:"));

    let shutdown = client.request(json!({"id": 2, "action": "shutdown"}));
    assert_eq!(shutdown["ok"], true);
    client.finish();
}
