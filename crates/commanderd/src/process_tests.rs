use super::*;
use crate::runtime::process_exists;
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
fn output_ring_wrap_around_retains_exact_tail_and_monotonic_cursor() {
    let mut ring = OutputRing::new(16);
    let chunks: [&[u8]; 7] = [
        b"012345", b"6789ab", b"cdefGH", b"IJKLMN", b"OPQRST", b"UVWXYZ", b"012345",
    ];
    let mut full = Vec::new();
    for chunk in chunks {
        ring.append(chunk);
        full.extend_from_slice(chunk);
    }
    assert_eq!(ring.cursor, full.len() as u64);
    assert_eq!(ring.bytes.len(), 16);
    let expected = String::from_utf8_lossy(&full[full.len() - 16..]).into_owned();
    assert_eq!(ring.text(), expected);
    // Confirm wrap-around actually exercised both VecDeque slices.
    assert!(!ring.bytes.as_slices().1.is_empty());
}

#[test]
fn output_ring_handles_chunks_larger_than_cap() {
    let mut ring = OutputRing::new(10);
    ring.append(b"seed");
    ring.append(b"0123456789abcdefghij");
    assert_eq!(ring.cursor, 24);
    assert_eq!(ring.bytes.len(), 10);
    assert_eq!(ring.text(), "abcdefghij");

    // Also handle chunk exactly equal to cap.
    ring.append(b"ABCDEFGHIJ");
    assert_eq!(ring.cursor, 34);
    assert_eq!(ring.text(), "ABCDEFGHIJ");
}

#[test]
fn output_ring_preserves_multibyte_utf8_across_wrap_boundary() {
    // Sweep across many byte alignments so 2-, 3-, and 4-byte UTF-8 sequences and
    // invalid bytes straddle the internal ring wrap boundary at every split offset.
    let samples: &[&[u8]] = &[
        "é".as_bytes(),
        "中".as_bytes(),
        "🚀".as_bytes(),
        "aé中🚀z".as_bytes(),
        b"\xff\x80",
        b"\xf0\x9f",
    ];

    for pad in 0..40usize {
        let mut ring = OutputRing::new(16);
        let mut expected_bytes = Vec::new();

        let prefix = vec![b'x'; pad];
        ring.append(&prefix);
        expected_bytes.extend_from_slice(&prefix);

        for sample in samples {
            ring.append(sample);
            expected_bytes.extend_from_slice(sample);

            assert_eq!(ring.cursor, expected_bytes.len() as u64);
            let tail_start = expected_bytes.len().saturating_sub(16);
            let expected = String::from_utf8_lossy(&expected_bytes[tail_start..]).into_owned();
            assert_eq!(ring.text(), expected);
        }
    }
}

#[test]
fn output_ring_handles_zero_cap_without_retaining_bytes() {
    let mut ring = OutputRing::new(0);
    ring.last_output_at_ms = 0;
    ring.append(b"hello world");
    assert_eq!(ring.cursor, 11);
    assert_eq!(ring.bytes.len(), 0);
    assert_eq!(ring.text(), "");
    assert!(ring.last_output_at_ms > 0);
}

#[test]
fn output_ring_grows_lazily_for_small_writes() {
    let mut ring = OutputRing::new(DEFAULT_RING_BYTES);
    ring.append(b"small output");
    assert_eq!(ring.cursor, 12);
    assert_eq!(ring.text(), "small output");
    assert!(
        ring.bytes.capacity() < DEFAULT_RING_BYTES,
        "small writes must not allocate full 1 MiB ring upfront"
    );
}

#[test]
fn output_ring_streams_high_volume_without_overallocating() {
    let mut ring = OutputRing::new(DEFAULT_RING_BYTES);
    let chunk_size = 8 * 1024;
    let total_bytes = 64 * 1024 * 1024;
    let chunks = total_bytes / chunk_size;
    let chunks_to_fill = DEFAULT_RING_BYTES / chunk_size;
    let mut chunk = vec![b'x'; chunk_size];
    let mut steady_state_cap = 0usize;

    for idx in 0..chunks {
        chunk[0] = b'a' + u8::try_from(idx % 26).expect("mod 26 fits in u8");
        ring.append(&chunk);
        if idx + 1 == chunks_to_fill {
            steady_state_cap = ring.bytes.capacity();
        }
    }

    assert_eq!(ring.cursor, total_bytes as u64);
    assert_eq!(ring.bytes.len(), DEFAULT_RING_BYTES);
    assert!(
        steady_state_cap <= DEFAULT_RING_BYTES,
        "backing capacity {} exceeded cap {}",
        steady_state_cap,
        DEFAULT_RING_BYTES
    );
    assert_eq!(
        ring.bytes.capacity(),
        steady_state_cap,
        "backing capacity grew during steady-state streaming"
    );
    let text = ring.text();
    assert_eq!(text.len(), DEFAULT_RING_BYTES);
    let expected_first =
        char::from(b'a' + u8::try_from((chunks - chunks_to_fill) % 26).expect("mod 26 fits"));
    assert_eq!(text.chars().next(), Some(expected_first));
}

#[test]
fn wait_for_exit_on_bin_true_completes_promptly() {
    let dir = if std::path::Path::new("/dev/shm").is_dir() {
        PathBuf::from("/dev/shm")
    } else {
        env::temp_dir()
    };
    let path = dir.join(format!(
        "commanderd-process-fast-exit-{}-{}.json",
        std::process::id(),
        now_ms()
    ));
    let ledger = RuntimeLedger::load_or_new(&path, "dev_native").unwrap();
    let mut supervisor = NativeProcessSupervisor::new("dev_native", ledger);
    let mut durations = Vec::with_capacity(5);
    for index in 0..5 {
        let job_id = format!("job_fast_exit_{index}");
        let mut req = request(&job_id, "");
        req.executable = Some("/bin/true".into());
        supervisor.spawn(req).unwrap();
        let started = Instant::now();
        let result = supervisor
            .wait_for(
                &job_id,
                WaitPolicy::Exit,
                Duration::from_secs(2),
                None,
                Duration::from_millis(50),
            )
            .unwrap();
        durations.push(started.elapsed());
        assert_eq!(result.wait_reason, "exit");
        assert_eq!(result.snapshot.state, RuntimeState::Exited);
        assert_eq!(result.snapshot.exit_code, Some(0));
    }
    durations.sort();
    let median = durations[durations.len() / 2];
    assert!(
        median < Duration::from_millis(100),
        "expected event-driven wait_for median < 100ms, got {:?} (all: {:?})",
        median,
        durations
    );
    let _ = fs::remove_file(path);
}

#[test]
fn wait_for_regex_wakes_on_output_without_polling_delay() {
    let (mut supervisor, path) = supervisor("event-regex");
    supervisor
        .spawn(request(
            "job_event_regex",
            "read line; printf 'token:%s' \"$line\"; /bin/sleep 5",
        ))
        .unwrap();
    supervisor
        .write_stdin("job_event_regex", "awake\n")
        .unwrap();
    let started = Instant::now();
    let result = supervisor
        .wait_for(
            "job_event_regex",
            WaitPolicy::Regex,
            Duration::from_secs(2),
            Some("token:awake"),
            Duration::from_millis(50),
        )
        .unwrap();
    let elapsed = started.elapsed();
    assert_eq!(result.wait_reason, "regex");
    assert_eq!(result.snapshot.state, RuntimeState::Running);
    assert!(
        elapsed < Duration::from_millis(500),
        "regex wait took too long: {elapsed:?}"
    );
    let cancelled = supervisor.cancel("job_event_regex").unwrap();
    assert_eq!(cancelled.state, RuntimeState::Cancelled);
    let _ = fs::remove_file(path);
}

#[test]
fn wait_for_idle_returns_when_output_goes_quiet() {
    let (mut supervisor, path) = supervisor("event-idle");
    supervisor
        .spawn(request("job_event_idle", "printf burst; /bin/sleep 5"))
        .unwrap();
    let started = Instant::now();
    let result = supervisor
        .wait_for(
            "job_event_idle",
            WaitPolicy::Idle,
            Duration::from_secs(2),
            None,
            Duration::from_millis(60),
        )
        .unwrap();
    let elapsed = started.elapsed();
    assert_eq!(result.wait_reason, "idle");
    assert_eq!(result.snapshot.state, RuntimeState::Running);
    assert_eq!(result.snapshot.stdout, "burst");
    assert!(
        elapsed < Duration::from_millis(500),
        "idle wait should return promptly after idle threshold, took {elapsed:?}"
    );
    let cancelled = supervisor.cancel("job_event_idle").unwrap();
    assert_eq!(cancelled.state, RuntimeState::Cancelled);
    let _ = fs::remove_file(path);
}

#[test]
fn wait_for_exit_timeout_cancels_process_group_promptly() {
    let (mut supervisor, path) = supervisor("event-timeout");
    supervisor
        .spawn(request("job_event_timeout", "/bin/sleep 30"))
        .unwrap();
    let started = Instant::now();
    let result = supervisor
        .wait_for(
            "job_event_timeout",
            WaitPolicy::Exit,
            Duration::from_millis(60),
            None,
            Duration::from_millis(50),
        )
        .unwrap();
    let elapsed = started.elapsed();
    assert_eq!(result.wait_reason, "timeout");
    assert_eq!(result.snapshot.state, RuntimeState::Cancelled);
    assert!(!process_exists(result.snapshot.pid));
    assert!(
        elapsed < Duration::from_secs(1),
        "timeout cancellation took too long: {elapsed:?}"
    );
    let _ = fs::remove_file(path);
}

#[test]
fn wait_for_regex_coalesces_chatty_output_to_cadence() {
    let (mut supervisor, path) = supervisor("event-regex-coalesce");
    supervisor
        .spawn(request(
            "job_chatty_regex",
            "dd if=/dev/zero bs=8192 count=256 2>/dev/null | tr '\\0' 'x'; printf 'COALESCED_DONE\\n'; /bin/sleep 5",
        ))
        .unwrap();
    let started = Instant::now();
    let result = supervisor
        .wait_for(
            "job_chatty_regex",
            WaitPolicy::Regex,
            Duration::from_secs(5),
            Some("COALESCED_DONE"),
            Duration::from_millis(50),
        )
        .unwrap();
    let elapsed = started.elapsed();
    assert_eq!(result.wait_reason, "regex");
    assert_eq!(result.snapshot.state, RuntimeState::Running);
    assert!(
        result.snapshot.stdout_cursor >= 2 * 1024 * 1024,
        "expected >= 2 MiB streamed (>= 256 8 KiB chunks), got {} bytes",
        result.snapshot.stdout_cursor
    );
    let cadence_windows =
        usize::try_from(elapsed.as_millis() / OUTPUT_REFRESH_CADENCE.as_millis()).unwrap_or(0);
    let max_expected_refreshes = cadence_windows + 5;
    assert!(
        supervisor.last_wait_refreshes <= max_expected_refreshes
            && supervisor.last_wait_refreshes < 64,
        "expected wait_for to coalesce chatty output refreshes (got {} refreshes in {:?}, max expected {})",
        supervisor.last_wait_refreshes,
        elapsed,
        max_expected_refreshes
    );
    let cancelled = supervisor.cancel("job_chatty_regex").unwrap();
    assert_eq!(cancelled.state, RuntimeState::Cancelled);
    let _ = fs::remove_file(path);
}

#[test]
fn wait_for_exit_ignores_chatty_output_and_wakes_immediately_on_exit() {
    let (mut supervisor, path) = supervisor("event-exit-chatty");
    supervisor
        .spawn(request(
            "job_chatty_exit",
            "dd if=/dev/zero bs=8192 count=128 2>/dev/null | tr '\\0' 'y'",
        ))
        .unwrap();
    let result = supervisor
        .wait_for(
            "job_chatty_exit",
            WaitPolicy::Exit,
            Duration::from_secs(5),
            None,
            Duration::from_millis(50),
        )
        .unwrap();
    assert_eq!(result.wait_reason, "exit");
    assert_eq!(result.snapshot.state, RuntimeState::Exited);
    assert_eq!(result.snapshot.exit_code, Some(0));
    assert!(
        result.snapshot.stdout_cursor >= 1024 * 1024,
        "expected >= 1 MiB streamed, got {} bytes",
        result.snapshot.stdout_cursor
    );
    assert!(
        supervisor.last_wait_refreshes <= 2,
        "expected WaitPolicy::Exit to ignore intermediate output chunks (got {} refreshes)",
        supervisor.last_wait_refreshes
    );
    let _ = fs::remove_file(path);
}

#[test]
fn metadata_only_snapshot_omits_output_while_preserving_cursors_and_state() {
    let (mut supervisor, path) = supervisor("metadata-only");
    supervisor
        .spawn(request(
            "job_meta",
            "printf hello-stdout; printf hello-stderr >&2; /bin/sleep 10",
        ))
        .unwrap();
    let deadline = Instant::now() + Duration::from_secs(2);
    let mut meta = supervisor.refresh_with_options("job_meta", false).unwrap();
    while (meta.stdout_cursor < 12 || meta.stderr_cursor < 12) && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(10));
        meta = supervisor.refresh_with_options("job_meta", false).unwrap();
    }
    assert_eq!(meta.state, RuntimeState::Running);
    assert!(meta.pid > 0);
    assert_eq!(meta.pgid, meta.pid);
    assert_eq!(meta.stdout, "");
    assert_eq!(meta.stderr, "");
    assert_eq!(meta.stdout_cursor, 12);
    assert_eq!(meta.stderr_cursor, 12);

    let full_running = supervisor.snapshot("job_meta").unwrap();
    assert_eq!(full_running.stdout, "hello-stdout");
    assert_eq!(full_running.stderr, "hello-stderr");
    assert_eq!(full_running.stdout_cursor, 12);
    assert_eq!(full_running.stderr_cursor, 12);

    let cancelled = supervisor.cancel("job_meta").unwrap();
    assert_eq!(cancelled.state, RuntimeState::Cancelled);
    assert_eq!(cancelled.stdout, "hello-stdout");
    assert_eq!(cancelled.stderr, "hello-stderr");

    let meta_terminal = supervisor.refresh_with_options("job_meta", false).unwrap();
    assert_eq!(meta_terminal.state, RuntimeState::Cancelled);
    assert_eq!(meta_terminal.stdout, "");
    assert_eq!(meta_terminal.stderr, "");
    assert_eq!(meta_terminal.stdout_cursor, 12);
    assert_eq!(meta_terminal.stderr_cursor, 12);

    let full_terminal = supervisor.refresh("job_meta").unwrap();
    assert_eq!(full_terminal.state, RuntimeState::Cancelled);
    assert_eq!(full_terminal.stdout, "hello-stdout");
    assert_eq!(full_terminal.stderr, "hello-stderr");
    let _ = fs::remove_file(path);
}

#[test]
fn wait_for_handles_unrepresentable_timeout_without_panicking() {
    let (mut supervisor, path) = supervisor("event-max-timeout");
    supervisor
        .spawn(request(
            "job_max_timeout",
            "printf 'first\\n'; /bin/sleep 0.02; printf 'READY\\n'; /bin/sleep 5",
        ))
        .unwrap();
    let result = supervisor
        .wait_for(
            "job_max_timeout",
            WaitPolicy::Regex,
            Duration::MAX,
            Some("READY"),
            Duration::from_millis(50),
        )
        .unwrap();
    assert_eq!(result.wait_reason, "regex");
    assert_eq!(result.snapshot.state, RuntimeState::Running);
    assert!(result.snapshot.stdout.contains("READY"));
    let cancelled = supervisor.cancel("job_max_timeout").unwrap();
    assert_eq!(cancelled.state, RuntimeState::Cancelled);
    let _ = fs::remove_file(path);
}

fn ledger_job(path: &std::path::Path, job_id: &str) -> JobRecord {
    RuntimeLedger::load_or_new(path, "dev_native")
        .unwrap()
        .snapshot()
        .jobs
        .iter()
        .find(|job| job.job_id == job_id)
        .cloned()
        .unwrap_or_else(|| panic!("expected job {job_id} in runtime ledger"))
}

fn assert_quarantined(
    supervisor: &mut NativeProcessSupervisor,
    path: &std::path::Path,
    job_id: &str,
    expected_reason: &str,
) {
    assert_eq!(supervisor.ledger_persist_count(), 1);
    let reloaded = RuntimeLedger::load_or_new(path, "dev_native").unwrap();
    assert_eq!(reloaded.native_cleanup_pending_count(), 1);
    let record = ledger_job(path, job_id);
    assert!(record.cleanup_pending);
    assert_eq!(record.runtime_owner.as_deref(), Some("commanderd"));
    assert_eq!(record.reason.as_deref(), Some(expected_reason));
    let blocked = supervisor
        .spawn(request("job_after_quarantine", "true"))
        .unwrap_err();
    assert!(blocked.to_string().starts_with("native_cleanup_pending:"));
}

fn sentinel_path(label: &str) -> PathBuf {
    let sentinel = env::temp_dir().join(format!(
        "commanderd-{label}-{}-{}",
        std::process::id(),
        now_ms()
    ));
    let _ = fs::remove_file(&sentinel);
    sentinel
}

#[test]
fn deferred_spawn_fast_exit_persists_once_with_exited_state() {
    let (mut supervisor, path) = supervisor("deferred-fast-exit");
    let mut req = request("job_deferred_fast", "");
    req.executable = Some("/bin/true".into());
    supervisor
        .spawn_deferred(req, Duration::from_millis(200))
        .unwrap();
    assert_eq!(supervisor.ledger_persist_count(), 0);
    assert!(!path.exists());
    supervisor.close_stdin("job_deferred_fast").unwrap();
    let result = supervisor
        .wait_for(
            "job_deferred_fast",
            WaitPolicy::Exit,
            Duration::from_secs(2),
            None,
            Duration::from_millis(50),
        )
        .unwrap();
    assert_eq!(result.wait_reason, "exit");
    assert_eq!(result.snapshot.state, RuntimeState::Exited);
    assert_eq!(result.snapshot.exit_code, Some(0));
    assert_eq!(supervisor.ledger_persist_count(), 1);
    let job = ledger_job(&path, "job_deferred_fast");
    assert_eq!(job.state, RuntimeState::Exited);
    assert_eq!(job.runtime_owner.as_deref(), Some("commanderd"));
    let _ = fs::remove_file(path);
}

#[test]
fn deferred_spawn_slow_job_persists_running_after_grace_window_then_exited() {
    let (mut supervisor, path) = supervisor("deferred-slow-exit");
    let sentinel = sentinel_path("deferred-sentinel");
    let command = format!(
        "while [ ! -f '{}' ]; do /bin/sleep 0.01; done",
        sentinel.display()
    );
    supervisor
        .spawn_deferred(
            request("job_deferred_slow", &command),
            Duration::from_millis(15),
        )
        .unwrap();
    assert_eq!(supervisor.ledger_persist_count(), 0);
    supervisor.close_stdin("job_deferred_slow").unwrap();

    let watch_path = path.clone();
    let watch_sentinel = sentinel.clone();
    let watcher = thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(2);
        while Instant::now() < deadline {
            let saw_running = RuntimeLedger::load_or_new(&watch_path, "dev_native")
                .ok()
                .is_some_and(|ledger| {
                    ledger.snapshot().jobs.iter().any(|job| {
                        job.job_id == "job_deferred_slow"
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

    let result = supervisor
        .wait_for(
            "job_deferred_slow",
            WaitPolicy::Exit,
            Duration::from_secs(5),
            None,
            Duration::from_millis(50),
        )
        .unwrap();
    assert!(
        watcher.join().unwrap(),
        "slow job must persist Running record with runtime_owner=commanderd after grace window"
    );
    assert_eq!(result.wait_reason, "exit");
    assert_eq!(result.snapshot.state, RuntimeState::Exited);
    assert_eq!(result.snapshot.exit_code, Some(0));
    assert_eq!(supervisor.ledger_persist_count(), 2);
    assert_eq!(
        ledger_job(&path, "job_deferred_slow").state,
        RuntimeState::Exited
    );
    let _ = fs::remove_file(sentinel);
    let _ = fs::remove_file(path);
}

#[test]
fn deferred_spawn_poll_without_wait_for_flushes_after_grace_window() {
    let (mut supervisor, path) = supervisor("deferred-poll-flush");
    let sentinel = sentinel_path("deferred-poll-sentinel");
    let command = format!(
        "while [ ! -f '{}' ]; do /bin/sleep 0.01; done",
        sentinel.display()
    );
    supervisor
        .spawn_deferred(
            request("job_deferred_poll", &command),
            Duration::from_millis(30),
        )
        .unwrap();
    assert_eq!(supervisor.ledger_persist_count(), 0);
    supervisor.close_stdin("job_deferred_poll").unwrap();

    // Poll before grace window expires: must not persist yet.
    assert_eq!(
        supervisor.refresh("job_deferred_poll").unwrap().state,
        RuntimeState::Running
    );
    assert_eq!(supervisor.ledger_persist_count(), 0);

    // Once grace window elapses, polling via refresh() must flush Running once.
    thread::sleep(Duration::from_millis(45));
    assert_eq!(
        supervisor.refresh("job_deferred_poll").unwrap().state,
        RuntimeState::Running
    );
    assert_eq!(supervisor.ledger_persist_count(), 1);
    let job = ledger_job(&path, "job_deferred_poll");
    assert_eq!(job.state, RuntimeState::Running);
    assert_eq!(job.runtime_owner.as_deref(), Some("commanderd"));

    // Subsequent polls while still running must not re-persist.
    assert_eq!(
        supervisor.refresh("job_deferred_poll").unwrap().state,
        RuntimeState::Running
    );
    assert_eq!(supervisor.ledger_persist_count(), 1);

    // Let child exit and confirm final terminal persist via polling.
    fs::write(&sentinel, b"go").unwrap();
    let deadline = Instant::now() + Duration::from_secs(2);
    let mut final_state = RuntimeState::Running;
    while Instant::now() < deadline {
        let snap = supervisor.refresh("job_deferred_poll").unwrap();
        if snap.state != RuntimeState::Running {
            final_state = snap.state;
            break;
        }
        thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(final_state, RuntimeState::Exited);
    assert_eq!(supervisor.ledger_persist_count(), 2);
    let _ = fs::remove_file(sentinel);
    let _ = fs::remove_file(path);
}

#[test]
fn deferred_spawn_cleanup_failure_during_grace_window_persists_quarantine() {
    let (mut supervisor, path) = supervisor("deferred-quarantine");
    supervisor
        .spawn_deferred(
            request("job_deferred_reaped", "/bin/sleep 30"),
            Duration::from_millis(500),
        )
        .unwrap();
    assert_eq!(supervisor.ledger_persist_count(), 0);
    let job = supervisor.jobs.get_mut("job_deferred_reaped").unwrap();
    kill_group(job.pgid, libc::SIGKILL).unwrap();
    job.child.wait().unwrap();

    assert_eq!(
        supervisor
            .refresh("job_deferred_reaped")
            .unwrap_err()
            .raw_os_error(),
        Some(libc::ECHILD)
    );
    assert_quarantined(
        &mut supervisor,
        &path,
        "job_deferred_reaped",
        "native_child_ownership_unverified",
    );
    let _ = fs::remove_file(path);
}

#[test]
fn default_spawn_persists_running_immediately_before_wait() {
    let (mut supervisor, path) = supervisor("default-immediate-persist");
    supervisor
        .spawn(request("job_immediate", "/bin/sleep 30"))
        .unwrap();
    assert_eq!(supervisor.ledger_persist_count(), 1);
    let record = ledger_job(&path, "job_immediate");
    assert_eq!(record.state, RuntimeState::Running);
    assert_eq!(record.runtime_owner.as_deref(), Some("commanderd"));
    assert_eq!(
        supervisor.cancel("job_immediate").unwrap().state,
        RuntimeState::Cancelled
    );
    assert_eq!(supervisor.ledger_persist_count(), 2);
    let _ = fs::remove_file(path);
}

#[test]
fn terminate_unpersisted_job_kills_and_reaps_running_child_without_ledger_write() {
    let (mut supervisor, path) = supervisor("terminate-unpersisted");
    let spawned = supervisor
        .spawn_deferred(
            request("job_terminate_unpersisted", "/bin/sleep 30"),
            Duration::from_millis(500),
        )
        .unwrap();
    assert!(supervisor.is_running("job_terminate_unpersisted"));
    assert_eq!(supervisor.ledger_persist_count(), 0);
    assert!(!path.exists());

    supervisor
        .terminate_unpersisted_job("job_terminate_unpersisted")
        .unwrap();
    assert!(!supervisor.is_running("job_terminate_unpersisted"));
    assert_eq!(supervisor.ledger_persist_count(), 0);
    assert!(!path.exists());
    assert_eq!(
        supervisor
            .snapshot("job_terminate_unpersisted")
            .unwrap()
            .state,
        RuntimeState::Cancelled
    );
    assert_eq!(unsafe { libc::kill(spawned.pid, 0) }, -1);
    assert_eq!(io::Error::last_os_error().raw_os_error(), Some(libc::ESRCH));
    let _ = fs::remove_file(path);
}

#[test]
fn terminate_unpersisted_job_marks_cleanup_unverified_on_group_kill_failure() {
    struct AnchorChild(Child);
    impl Drop for AnchorChild {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }

    let (mut supervisor, path) = supervisor("terminate-unpersisted-group-fail");
    supervisor
        .spawn_deferred(
            request("job_group_moved", "/bin/sleep 30"),
            Duration::from_millis(500),
        )
        .unwrap();
    assert_eq!(supervisor.ledger_persist_count(), 0);

    let mut anchor_cmd = Command::new("/bin/sleep");
    anchor_cmd.arg("30");
    unsafe {
        anchor_cmd.pre_exec(|| {
            if libc::setpgid(0, 0) == -1 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let anchor = AnchorChild(anchor_cmd.spawn().unwrap());
    let anchor_pgid = i32::try_from(anchor.0.id()).unwrap();

    let mut moved_cmd = Command::new("/bin/sleep");
    moved_cmd.arg("30");
    unsafe {
        moved_cmd.pre_exec(move || {
            if libc::setpgid(0, anchor_pgid) == -1 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let moved_child = moved_cmd.spawn().unwrap();
    let moved_pid = i32::try_from(moved_child.id()).unwrap();

    let job = supervisor.jobs.get_mut("job_group_moved").unwrap();
    let _ = kill_group(job.pgid, libc::SIGKILL);
    let _ = job.child.wait();
    job.child = moved_child;
    job.pgid = moved_pid;

    let error = supervisor
        .terminate_unpersisted_job("job_group_moved")
        .unwrap_err();
    assert_eq!(error.kind(), io::ErrorKind::PermissionDenied);
    assert_eq!(unsafe { libc::kill(moved_pid, 0) }, -1);
    assert_eq!(io::Error::last_os_error().raw_os_error(), Some(libc::ESRCH));
    assert_eq!(unsafe { libc::kill(anchor_pgid, 0) }, 0);
    assert_quarantined(
        &mut supervisor,
        &path,
        "job_group_moved",
        "native_group_cleanup_failed",
    );
    let _ = fs::remove_file(path);
}

#[test]
fn terminate_unpersisted_job_marks_cleanup_unverified_on_ownership_failure() {
    let (mut supervisor, path) = supervisor("terminate-unpersisted-echild");
    supervisor
        .spawn_deferred(
            request("job_unowned_echild", "/bin/sleep 30"),
            Duration::from_millis(500),
        )
        .unwrap();
    assert_eq!(supervisor.ledger_persist_count(), 0);

    let job = supervisor.jobs.get_mut("job_unowned_echild").unwrap();
    kill_group(job.pgid, libc::SIGKILL).unwrap();
    job.child.wait().unwrap();

    let error = supervisor
        .terminate_unpersisted_job("job_unowned_echild")
        .unwrap_err();
    assert_eq!(error.raw_os_error(), Some(libc::ECHILD));
    assert_quarantined(
        &mut supervisor,
        &path,
        "job_unowned_echild",
        "native_child_ownership_unverified",
    );
    let _ = fs::remove_file(path);
}
