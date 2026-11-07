----------------------------- MODULE Reconcile -----------------------------
EXTENDS TLC, Naturals
CONSTANTS BROKEN_NATIVE, BROKEN_TASK, BROKEN_CLEANUP
VARIABLES job0, owner, alive, task0, linked, pending0, job, task, pending, acceptsWork, step
vars == <<job0, owner, alive, task0, linked, pending0, job, task, pending, acceptsWork, step>>

Phases == {"open", "running", "exited", "signaled", "failed", "timeout", "cancelled", "lost"}
Owners == {"native", "node", "ownerless"}
Links == {"job", "missing", "none"}

Init == /\ job0 \in Phases
        /\ owner \in Owners
        /\ alive \in BOOLEAN
        /\ task0 \in Phases
        /\ linked \in Links
        /\ pending0 \in BOOLEAN
        /\ job = job0
        /\ task = task0
        /\ pending = pending0
        /\ acceptsWork = ~pending0
        /\ step = 0

lostNow == job = "running" /\ owner = "native" /\ (~BROKEN_NATIVE \/ ~alive)
nextJob == IF lostNow THEN "lost" ELSE job
nextPending == IF BROKEN_CLEANUP THEN lostNow ELSE pending \/ lostNow
lostTask == task = "running" /\
            IF BROKEN_TASK
            THEN linked = "job" /\ lostNow
            ELSE ~(linked = "job" /\ nextJob = "running")

Supervise == /\ step < 2
             /\ job' = nextJob
             /\ task' = IF lostTask THEN "lost" ELSE task
             /\ pending' = nextPending
             /\ acceptsWork' = ~nextPending
             /\ step' = step + 1
             /\ UNCHANGED <<job0, owner, alive, task0, linked, pending0>>
Done == /\ step = 2 /\ UNCHANGED vars
Next == Supervise \/ Done
Spec == Init /\ [][Next]_vars

NativeCleared == (step > 0 /\ owner = "native" /\ job0 = "running") => job = "lost"
NodeUntouched == (step > 0 /\ (owner # "native" \/ job0 # "running")) => job = job0
TaskFollows == (step > 0 /\ task = "running") => (linked = "job" /\ job = "running")
TerminalTaskUntouched == (step > 0 /\ task0 # "running") => task = task0
StickyCleanup == (step > 0 /\ (pending0 \/ (owner = "native" /\ job0 = "running"))) => pending
FreshWorkBlocked == (step > 0 /\ pending) => ~acceptsWork
=============================================================================
