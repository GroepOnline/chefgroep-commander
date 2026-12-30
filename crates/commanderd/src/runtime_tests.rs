use super::*;
use std::env;

fn test_path(name: &str) -> PathBuf {
    env::temp_dir().join(format!(
        "commanderd-runtime-{name}-{}-{}.json",
        std::process::id(),
        now_ms()
    ))
}

// Explicit conversion instead of `as`: a PID that does not fit i32 would
// otherwise wrap silently and address an unrelated process.
fn current_pid() -> i32 {
    i32::try_from(std::process::id()).expect("current PID must fit in i32")
}

fn running_job(job_id: &str, pid: i32) -> JobRecord {
    JobRecord {
        job_id: job_id.to_string(),
        session_id: "ses_test".to_string(),
        pid: Some(pid),
        pgid: Some(pid),
        state: RuntimeState::Running,
        exit_code: None,
        signal: None,
        runtime_owner: None,
        cleanup_pending: false,
        reason: None,
        updated_at_ms: now_ms(),
    }
}

#[test]
fn stale_running_job_and_task_are_reconciled_to_lost() {
    let path = test_path("stale");
    let mut ledger = RuntimeLedger::load_or_new(&path, "dev_test").unwrap();
    ledger
        .snapshot_mut()
        .jobs
        .push(running_job("job_stale", i32::MAX));
    ledger.snapshot_mut().tasks.push(TaskRecord {
        task_id: "task_stale".to_string(),
        session_id: "ses_test".to_string(),
        job_id: Some("job_stale".to_string()),
        agent_type: None,
        cwd: None,
        state: RuntimeState::Running,
        reason: None,
        updated_at_ms: now_ms(),
    });
    ledger.persist().unwrap();

    let mut reloaded = RuntimeLedger::load_or_new(&path, "dev_test").unwrap();
    let summary = reloaded.reconcile();
    assert_eq!(summary.jobs_checked, 1);
    assert_eq!(summary.jobs_lost, 1);
    assert_eq!(summary.tasks_lost, 1);
    assert_eq!(reloaded.snapshot().jobs[0].state, RuntimeState::Lost);
    assert_eq!(reloaded.snapshot().tasks[0].state, RuntimeState::Lost);
    reloaded.persist().unwrap();

    let final_state = RuntimeLedger::load_or_new(&path, "dev_test").unwrap();
    assert_eq!(final_state.snapshot().jobs[0].state, RuntimeState::Lost);
    let _ = fs::remove_file(path);
}

#[cfg(unix)]
#[test]
fn native_restart_never_signals_a_historical_process_group() {
    use std::os::unix::process::CommandExt;
    use std::process::{Child, Command};

    struct OwnedFixture(Child);
    impl Drop for OwnedFixture {
        fn drop(&mut self) {
            let _ = self.0.kill();
            let _ = self.0.wait();
        }
    }
    // This separate group belongs to the test, not the restarted ledger.
    // Never put this test process's own PID/PGID into a signaling fixture.
    let mut command = Command::new("/bin/sleep");
    command.arg("30");
    unsafe {
        command.pre_exec(|| {
            if libc::setpgid(0, 0) == -1 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        });
    }
    let mut child = OwnedFixture(command.spawn().unwrap());
    let pid = i32::try_from(child.0.id()).expect("child PID must fit in i32");
    let path = test_path("native-orphan");
    let mut ledger = RuntimeLedger::load_or_new(&path, "dev_native").unwrap();
    let mut job = running_job("job_native_orphan", pid);
    job.runtime_owner = Some("commanderd".to_string());
    ledger.snapshot_mut().jobs.push(job);
    ledger.snapshot_mut().tasks.push(TaskRecord {
        task_id: "task_native_orphan".to_string(),
        session_id: "ses_test".to_string(),
        job_id: Some("job_native_orphan".to_string()),
        agent_type: Some("cursor".to_string()),
        cwd: Some("/tmp".to_string()),
        state: RuntimeState::Running,
        reason: None,
        updated_at_ms: now_ms(),
    });
    ledger.persist().unwrap();

    for restart in 0..3 {
        let mut reloaded = RuntimeLedger::load_or_new(&path, "dev_native").unwrap();
        let summary = reloaded.reconcile_native_orphans();
        reloaded.persist().unwrap();
        assert_eq!(summary.jobs_checked, usize::from(restart == 0));
        assert_eq!(summary.process_groups_killed, 0);
        assert_eq!(summary.jobs_lost, usize::from(restart == 0));
        assert_eq!(summary.tasks_lost, usize::from(restart == 0));
        assert_eq!(summary.cleanup_pending, 1);
        assert_eq!(reloaded.snapshot().jobs[0].state, RuntimeState::Lost);
        assert!(reloaded.snapshot().jobs[0].cleanup_pending);
        assert_eq!(
            reloaded.snapshot().jobs[0].reason.as_deref(),
            Some("native_owner_restart_cleanup_unverified")
        );
        assert_eq!(reloaded.snapshot().tasks[0].state, RuntimeState::Lost);
        assert!(
            child.0.try_wait().unwrap().is_none(),
            "historical PGID must never authorize a signal"
        );
    }
    fs::remove_file(path).unwrap();
}

#[test]
fn cleanup_marker_is_backward_compatible_and_preserves_legacy_uncertainty() {
    let mut job = running_job("legacy", i32::MAX);
    let value = serde_json::to_value(&job).unwrap();
    assert!(value.get("cleanup_pending").is_none());
    let decoded: JobRecord = serde_json::from_value(value).unwrap();
    assert!(!decoded.cleanup_pending);
    job.runtime_owner = Some("commanderd".into());
    job.state = RuntimeState::Lost;
    job.reason = Some("native_owner_restart_not_reattachable".into());
    let mut ledger = RuntimeLedger::load_or_new(test_path("legacy-cleanup"), "dev_native").unwrap();
    ledger.snapshot_mut().jobs.push(job);
    let summary = ledger.reconcile_native_orphans();
    assert_eq!(summary.jobs_lost, 0);
    assert_eq!(summary.process_groups_killed, 0);
    assert_eq!(summary.cleanup_pending, 1);
    assert!(ledger.snapshot().jobs[0].cleanup_pending);
    assert_eq!(ledger.reconcile_native_orphans().cleanup_pending, 1);
}

#[test]
fn general_reconcile_cannot_clear_native_cleanup_uncertainty() {
    let path = test_path("general-native-cleanup");
    let mut ledger = RuntimeLedger::load_or_new(&path, "dev_native").unwrap();
    let mut job = running_job("old_native", i32::MAX);
    job.runtime_owner = Some("commanderd".into());
    ledger.snapshot_mut().jobs.push(job);
    let summary = ledger.reconcile();
    assert_eq!(summary.jobs_checked, 1);
    assert_eq!(summary.jobs_lost, 1);
    assert_eq!(summary.cleanup_pending, 1);
    ledger.persist().unwrap();
    let mut reloaded = RuntimeLedger::load_or_new(&path, "dev_native").unwrap();
    let again = reloaded.reconcile_native_orphans();
    assert_eq!(again.jobs_lost, 0);
    assert_eq!(again.cleanup_pending, 1);
    fs::remove_file(path).unwrap();
}

#[test]
fn current_process_remains_running() {
    let path = test_path("alive");
    let mut ledger = RuntimeLedger::load_or_new(&path, "dev_test").unwrap();
    ledger
        .snapshot_mut()
        .jobs
        .push(running_job("job_alive", current_pid()));
    let summary = ledger.reconcile();
    assert_eq!(summary.jobs_alive, 1);
    assert_eq!(summary.jobs_lost, 0);
    assert_eq!(ledger.snapshot().jobs[0].state, RuntimeState::Running);
    let _ = fs::remove_file(path);
}

#[test]
fn native_orphan_restart_matches_the_holding_rules() {
    let path = test_path("holding");
    let mut ledger = RuntimeLedger::load_or_new(&path, "dev_model").unwrap();
    let phases = [
        RuntimeState::Open,
        RuntimeState::Running,
        RuntimeState::Exited,
        RuntimeState::Signaled,
        RuntimeState::Failed,
        RuntimeState::Timeout,
        RuntimeState::Cancelled,
        RuntimeState::Lost,
    ];
    for owner in [Some("commanderd"), Some("node"), None] {
        for pid in [i32::MAX, current_pid()] {
            for before in &phases {
                for task_before in &phases {
                    for link in [Some("job_model"), Some("missing_job"), None] {
                        ledger.snapshot_mut().jobs = vec![JobRecord {
                            job_id: "job_model".to_string(),
                            session_id: "ses".to_string(),
                            pid: Some(pid),
                            // The separate process-group test owns a real child.
                            // This exhaustive state table must never signal our PID.
                            pgid: None,
                            state: before.clone(),
                            exit_code: None,
                            signal: None,
                            runtime_owner: owner.map(str::to_string),
                            cleanup_pending: false,
                            reason: None,
                            updated_at_ms: 1,
                        }];
                        ledger.snapshot_mut().tasks = vec![TaskRecord {
                            task_id: "task_model".to_string(),
                            session_id: "ses".to_string(),
                            job_id: link.map(str::to_string),
                            agent_type: None,
                            cwd: None,
                            state: task_before.clone(),
                            reason: None,
                            updated_at_ms: 1,
                        }];
                        let native_lost = owner == Some("commanderd") && before.is_running();
                        let after = if native_lost {
                            RuntimeState::Lost
                        } else {
                            before.clone()
                        };
                        let task_lost = task_before.is_running()
                            && !(link == Some("job_model") && after.is_running());
                        let job_record_before = ledger.snapshot().jobs[0].clone();
                        let task_record_before = ledger.snapshot().tasks[0].clone();
                        let summary = ledger.reconcile_native_orphans();
                        assert_eq!(ledger.snapshot().jobs[0].state, after);
                        assert_eq!(
                            ledger.snapshot().tasks[0].state,
                            if task_lost {
                                RuntimeState::Lost
                            } else {
                                task_before.clone()
                            },
                            "owner={owner:?} job={before:?} task={task_before:?} link={link:?}"
                        );
                        assert_eq!(summary.jobs_checked, usize::from(native_lost));
                        assert_eq!(summary.jobs_lost, usize::from(native_lost));
                        assert_eq!(summary.tasks_lost, usize::from(task_lost));
                        assert_eq!(summary.process_groups_killed, 0);
                        assert_eq!(summary.cleanup_pending, usize::from(native_lost));
                        assert_eq!(ledger.snapshot().jobs[0].cleanup_pending, native_lost);
                        if !native_lost {
                            assert_eq!(ledger.snapshot().jobs[0], job_record_before);
                        }
                        if !task_lost {
                            assert_eq!(ledger.snapshot().tasks[0], task_record_before);
                        }
                        // Repeated startup does not mutate terminal records.
                        let snapshot = ledger.snapshot().clone();
                        let again = ledger.reconcile_native_orphans();
                        assert_eq!(again.jobs_lost, 0);
                        assert_eq!(again.tasks_lost, 0);
                        assert_eq!(again.cleanup_pending, usize::from(native_lost));
                        assert_eq!(*ledger.snapshot(), snapshot);
                    }
                }
            }
        }
    }
}

#[test]
fn device_affinity_is_enforced_on_reload() {
    let path = test_path("affinity");
    let ledger = RuntimeLedger::load_or_new(&path, "dev_one").unwrap();
    ledger.persist().unwrap();
    let err = RuntimeLedger::load_or_new(&path, "dev_two").unwrap_err();
    assert_eq!(err.kind(), io::ErrorKind::PermissionDenied);
    let _ = fs::remove_file(path);
}

#[test]
fn vendor_state_components_are_rejected() {
    let path = env::temp_dir()
        .join(".desktop-commander-device")
        .join("runtime.json");
    let err = RuntimeLedger::load_or_new(path, "dev_test").unwrap_err();
    assert_eq!(err.kind(), io::ErrorKind::PermissionDenied);
}

#[test]
fn clean_reconcile_skips_conditional_persist_for_missing_and_clean_files() {
    let missing_path = test_path("clean-missing");
    let mut ledger = RuntimeLedger::load_or_new(&missing_path, "dev_clean").unwrap();
    assert!(!ledger.is_dirty());
    let summary = ledger.reconcile();
    assert_eq!(summary.jobs_lost, 0);
    assert_eq!(summary.tasks_lost, 0);
    assert!(!ledger.is_dirty());
    assert!(!ledger.persist_if_dirty().unwrap());
    assert!(!missing_path.exists());

    let native_summary = ledger.reconcile_native_orphans();
    assert_eq!(native_summary.jobs_lost, 0);
    assert_eq!(native_summary.tasks_lost, 0);
    assert!(!ledger.is_dirty());
    assert!(!ledger.persist_if_dirty().unwrap());
    assert!(!missing_path.exists());

    // Explicitly persisting an empty ledger still writes unconditionally.
    ledger.persist().unwrap();
    assert!(missing_path.exists());

    let mut reloaded = RuntimeLedger::load_or_new(&missing_path, "dev_clean").unwrap();
    assert!(!reloaded.is_dirty());
    reloaded.reconcile();
    assert!(!reloaded.is_dirty());
    assert!(!reloaded.persist_if_dirty().unwrap());
    reloaded.reconcile_native_orphans();
    assert!(!reloaded.is_dirty());
    assert!(!reloaded.persist_if_dirty().unwrap());
    let _ = fs::remove_file(missing_path);
}

#[test]
fn dirty_mutations_and_legacy_lost_upgrade_persist_and_clear_dirty_flag() {
    let path = test_path("legacy-dirty-persist");
    let mut ledger = RuntimeLedger::load_or_new(&path, "dev_legacy").unwrap();
    assert!(!ledger.is_dirty());
    let mut legacy_job = running_job("job_legacy_lost", i32::MAX);
    legacy_job.runtime_owner = Some("commanderd".to_string());
    legacy_job.state = RuntimeState::Lost;
    legacy_job.reason = Some("native_owner_restart_not_reattachable".to_string());
    ledger.snapshot_mut().jobs.push(legacy_job);
    assert!(ledger.is_dirty());
    assert!(ledger.persist_if_dirty().unwrap());
    assert!(!ledger.is_dirty());
    assert!(!ledger.persist_if_dirty().unwrap());

    let mut reloaded = RuntimeLedger::load_or_new(&path, "dev_legacy").unwrap();
    assert!(!reloaded.is_dirty());
    let summary = reloaded.reconcile_native_orphans();
    assert_eq!(summary.jobs_lost, 0);
    assert_eq!(summary.cleanup_pending, 1);
    assert!(reloaded.is_dirty());
    assert!(reloaded.persist_if_dirty().unwrap());
    assert!(!reloaded.is_dirty());

    let mut verified = RuntimeLedger::load_or_new(&path, "dev_legacy").unwrap();
    assert!(verified.snapshot().jobs[0].cleanup_pending);
    assert_eq!(
        verified.snapshot().jobs[0].reason.as_deref(),
        Some("native_owner_restart_cleanup_unverified")
    );
    // Subsequent clean restart under quarantine must not mark dirty.
    let again = verified.reconcile_native_orphans();
    assert_eq!(again.cleanup_pending, 1);
    assert!(!verified.is_dirty());
    assert!(!verified.persist_if_dirty().unwrap());
    let _ = fs::remove_file(path);
}

#[test]
fn explicit_persist_clears_dirty_flag_for_subsequent_conditional_persist() {
    let path = test_path("explicit-persist-clears-dirty");
    let mut ledger = RuntimeLedger::load_or_new(&path, "dev_explicit").unwrap();
    ledger
        .snapshot_mut()
        .jobs
        .push(running_job("job_explicit", i32::MAX));
    assert!(ledger.is_dirty());

    ledger.persist().unwrap();
    assert!(!ledger.is_dirty());
    assert!(!ledger.persist_if_dirty().unwrap());
    let _ = fs::remove_file(path);
}
