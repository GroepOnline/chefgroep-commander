---- MODULE Reconcile ----
\* One stored job and one stored task, then one call to
\* RuntimeLedger::reconcile_native_orphans (crates/commanderd/src/runtime.rs).
\* supervise::run_stdio makes that call before it emits ready.
\* BROKEN models the rejected substitute: keep a native running job when its
\* process is still alive, which is what RuntimeLedger::reconcile does and
\* what run_stdio must not do.

EXTENDS TLC

CONSTANTS BROKEN

VARIABLES job0, owner, alive, task0, linked, job, task, step

vars == <<job0, owner, alive, task0, linked, job, task, step>>

Phases == {"running", "exited", "lost"}
Owners == {"native", "node"}

Init ==
  /\ job0 \in Phases
  /\ owner \in Owners
  /\ alive \in BOOLEAN
  /\ task0 \in Phases
  /\ linked \in BOOLEAN
  /\ job = job0
  /\ task = task0
  /\ step = "before"

\* The job is inserted into lost_job_ids only when this call flips it.
\* BROKEN drops that flip while the recorded process still exists.
lostNow ==
  /\ job0 = "running"
  /\ owner = "native"
  /\ (~BROKEN \/ ~alive)

Supervise ==
  /\ step = "before"
  /\ job' = IF lostNow THEN "lost" ELSE job0
  /\ task' = IF task0 = "running" /\ linked /\ lostNow THEN "lost" ELSE task0
  /\ step' = "after"
  /\ UNCHANGED <<job0, owner, alive, task0, linked>>

Done ==
  /\ step = "after"
  /\ UNCHANGED vars

Next == Supervise \/ Done

Spec == Init /\ [][Next]_vars

\* A native-owned running job is lost after supervise startup, even if its pid exists.
NativeCleared ==
  step = "after" /\ owner = "native" /\ job0 = "running" => job = "lost"

\* A job this call does not own stays in the phase it had.
NodeUntouched ==
  step = "after" /\ (owner # "native" \/ job0 # "running") => job = job0

\* A task that is still running after the call has a job that is still running.
\* The function only loses a task whose job id was inserted on this call, so
\* this rule fails for a task left running beside an already exited or lost job.
TaskFollows ==
  step = "after" /\ task = "running" /\ linked => job = "running"

====
