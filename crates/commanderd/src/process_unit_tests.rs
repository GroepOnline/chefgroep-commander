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
    let pgid = i32::try_from(child.id()).unwrap();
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
    let mut moved = spawn(i32::try_from(anchor.0.id()).unwrap());
    let error = owned_child_exited(&moved.0, i32::try_from(moved.0.id()).unwrap()).unwrap_err();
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
