--------------------------- MODULE JourneyUpgrade ---------------------------
EXTENDS Naturals, ICRules, ICClock
CONSTANT Fault
VARIABLES clock, job, lock, paused, installed, council, bounced
vars == <<clock, job, lock, paused, installed, council, bounced>>

\* Three adopted approvals. Job 1 has paused A and waits for its final
\* status read until its deadline. Jobs 2 and 3 pin the same releases on A
\* and B respectively. Both remain live throughout this bounded interval.
Day == 86400
Expiry == 8 * Day
Fresh == {2,3}
App(i) == IF i = 3 THEN "B" ELSE "A"
LiveFresh == Now(clock, "root") >= 6 * Day + 1 /\ Live(clock, "root", 13 * Day + 1)
Active == {i \in 1..3 : job[i] \in {"Checking","Pausing","Resuming","Sent","Applied"}}
Completed == council = <<"Failed","Executed","Executed">>

Init ==
    /\ clock = Start({"root"}, Expiry - 10)
    /\ job = <<"Pausing","Idle","Idle">>
    /\ lock = [a \in {"A","B"} |-> IF a = "A" THEN 1 ELSE 0]
    /\ paused = {"A"} /\ installed = {}
    /\ bounced = FALSE
    /\ council = <<"Reserved","Adopted","Adopted">>

\* Governance reserves one terminal record before contacting root.
\* Root's busy refusal leaves that reservation but does not create job 2.
Prepare(i) ==
    /\ council[i] = "Adopted" /\ LiveFresh
    /\ council' = [council EXCEPT ![i] = "Reserved"]
    /\ UNCHANGED <<clock, job, lock, paused, installed, bounced>>
Busy ==
    /\ council[2] = "Reserved" /\ lock["A"] = 1 /\ ~bounced
    /\ bounced' = TRUE
    /\ UNCHANGED <<clock, job, lock, paused, installed, council>>

Admit(i) ==
    /\ job[i] = "Idle" /\ LiveFresh /\ lock[App(i)] = 0
    /\ Fault # "Global" \/ (lock["A"] = 0 /\ lock["B"] = 0)
    /\ council[i] = "Reserved"
    /\ Fault # "Duplicate" \/ i # 2 \/ ~bounced
    /\ job' = [job EXCEPT ![i] = "Checking"]
    /\ lock' = [lock EXCEPT ![App(i)] = i]
    /\ UNCHANGED <<clock, paused, installed, council, bounced>>

Expire ==
    /\ job[1] = "Pausing"
    /\ clock' = Advance(clock, "root", Expiry)
    /\ job' = [job EXCEPT ![1] = "Resuming"]
    /\ UNCHANGED <<lock, paused, installed, council, bounced>>

\* The old app must actually resume before root releases A. The old
\* governance receipt can be collected much later, even after A upgrades.
Release ==
    /\ job[1] = "Resuming" /\ ~Live(clock, "root", Expiry)
    /\ lock["A"] = 1 /\ "A" \in paused
    /\ paused' = paused \ {"A"}
    /\ lock' = [lock EXCEPT !["A"] = 0]
    /\ job' = [job EXCEPT ![1] = "Expired"]
    /\ UNCHANGED <<clock, installed, council, bounced>>

\* Assume controlled compatible targets and a successful drain and KEEP.
\* Root still owns the lock while waiting for the management callback.
Step(i) ==
    /\ lock[App(i)] = i
    /\ UNCHANGED <<clock,council,bounced>>
    /\ CASE job[i] = "Checking" ->
              /\ App(i) \notin paused /\ App(i) \notin installed
              /\ paused' = paused \cup {App(i)}
              /\ job' = [job EXCEPT ![i] = "Pausing"]
              /\ UNCHANGED <<installed,lock>>
         [] job[i] = "Pausing" ->
              /\ LiveFresh /\ App(i) \in paused
              /\ job' = [job EXCEPT ![i] = "Sent"]
              /\ UNCHANGED <<paused,installed,lock>>
         [] job[i] = "Sent" ->
              /\ job' = [job EXCEPT ![i] = "Applied"]
              /\ installed' = installed \cup {App(i)}
              /\ paused' = paused \ {App(i)}
              /\ UNCHANGED lock
         [] job[i] = "Applied" ->
              /\ job' = [job EXCEPT ![i] = "Done"]
              /\ lock' = [lock EXCEPT ![App(i)] = 0]
              /\ UNCHANGED <<installed,paused>>
         [] OTHER -> FALSE

Collect(i) ==
    /\ council[i] = "Reserved" /\ job[i] \in {"Expired","Done"}
    /\ council' = [council EXCEPT ![i] = IF job[i] = "Done" THEN "Executed" ELSE "Failed"]
    /\ UNCHANGED <<clock, job, lock, paused, installed, bounced>>

Progress == Busy \/ Expire \/ Release \/ (\E i \in Fresh : Prepare(i) \/ Admit(i) \/ Step(i))
            \/ (\E i \in 1..3 : Collect(i))
Next == Progress \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

\* Derive eligibility from the jobs independently of the lock map.
\* No fairness assumption. Each changing step advances a finite stage.
UpgradeAvailable ==
    /\ (ENABLED Progress) = ~Completed
    /\ \A i \in Fresh :
        /\ (ENABLED Prepare(i)) = (council[i] = "Adopted")
        /\ (ENABLED Admit(i)) = (council[i] = "Reserved" /\ job[i] = "Idle"
                                  /\ App(i) \notin {App(j) : j \in Active})
        /\ (ENABLED Step(i)) = (i \in Active)
    /\ \A i \in 1..3 :
        /\ (lock[App(i)] = i) = (i \in Active)
        /\ (ENABLED Collect(i)) = (job[i] \in {"Expired","Done"} /\ council[i] = "Reserved")
    /\ (Completed => installed = {"A","B"} /\ paused = {} /\ Active = {})

NeverIndependent == ~(bounced /\ job[1] = "Pausing" /\ council[3] = "Executed")
NeverRetry == ~(bounced /\ job[2] = "Done" /\ council[1] = "Reserved")
NeverCompleted == ~(bounced /\ Completed)
============================================================================
