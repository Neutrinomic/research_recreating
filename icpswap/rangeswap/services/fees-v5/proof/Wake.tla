------------------------------ MODULE Wake ------------------------------
EXTENDS Integers, ICRules
CONSTANT Fault
VARIABLES s, remaining, event, correct
vars == <<s, remaining, event, correct>>

\* Model seconds here. Wake.smt2 checks the timestamp arithmetic in u64 ns.
\* The retained owner o contains policy, last daily check and representative
\* work, including a manual command and phase 2's delayed swap. An active
\* command can only be advanced by the existing worker. No timer is evidence.
Minute == 60
Day == 86400
Now == 100000
Max(a,b) == IF a > b THEN a ELSE b
Min(a,b) == IF a < b THEN a ELSE b
Owner(auto,phase,last) ==
    [auto |-> auto, phase |-> phase, last |-> last,
     swap |-> IF phase = "Delay" THEN Now + 2*Day ELSE 0,
     command |-> IF phase \in {"Active","Manual"} THEN 7 ELSE 0]
InitialOwners == {Owner(FALSE,"Idle",0), Owner(TRUE,"Idle",0),
                  Owner(TRUE,"Idle",Now), Owner(TRUE,"Idle",Now-Day+10),
                  Owner(TRUE,"Active",Now), Owner(TRUE,"Manual",0),
                  Owner(TRUE,"Manual",Now), Owner(TRUE,"Scan",Now),
                  Owner(TRUE,"Delay",Now)}
Fresh(o,t) ==
    LET minute == t + Minute
    IN CASE o.phase \in {"Idle","Manual"} /\ o.last # 0 -> Max(minute,o.last + Day)
         [] o.phase = "Delay" /\ Fault # "Swap" -> Max(minute,o.swap)
         [] OTHER -> minute
Arm(o,t,old) ==
    IF ~o.auto /\ Fault # "Disabled" THEN 0
    ELSE IF o.phase = "Manual" /\ Fault # "Poll" THEN old
    ELSE IF old = 0 \/ Fault = "Postpone" THEN Fresh(o,t)
    ELSE Min(old,Fresh(o,t))
Init ==
    /\ \E o \in InitialOwners :
          LET initial == CASE ~o.auto -> 0
                           [] o.phase = "Delay" -> o.swap
                           [] o.phase \in {"Idle","Manual"} /\ o.last = Now -> Now+Day
                           [] OTHER -> Now+Minute
          IN s = [o |-> o, time |-> Now, at |-> initial, busy |-> FALSE,
               paused |-> FALSE, sent |-> 0, answered |-> 0, pending |-> FALSE]
    /\ remaining = 4 /\ event = "Init" /\ correct = TRUE

\* Independent conditions on the new deadline, without using Arm or Fresh.
\* A retained earlier task may have less than a minute left.
Scheduled(v) ==
    LET m == v.time + Minute
    IN CASE ~v.o.auto \/ v.o.phase = "Manual" -> v.at = 0
         [] v.o.phase = "Delay" /\ v.o.swap > m -> v.at = v.o.swap
         [] v.o.phase \in {"Idle","Manual"} /\ v.o.last # 0 /\ v.o.last + Day > m ->
              v.at = v.o.last + Day
         [] OTHER -> v.at = m
Observe(v,label,ok) ==
    /\ s' = v /\ event' = label /\ correct' = ok
    /\ remaining' = remaining - 1

\* Attempt a controller operation before the next task. Refused changes
\* leave both the old deadline and business state untouched.
Edit(kind,controller) ==
    LET t == s.time + 30
        allow == controller /\ s.o.phase = "Idle"
        accept == allow \/ Fault = "Guard"
        o == IF ~accept THEN s.o
             ELSE CASE kind = "Start" -> [s.o EXCEPT !.phase = "Active"]
                    [] kind = "Toggle" -> [s.o EXCEPT !.auto = ~@]
                    [] OTHER -> s.o
        \* Cancellation must invalidate the old slot before dropping Alarm.
        at == IF ~accept \/ (kind = "Start" /\ Fault = "Start")
                 \/ (kind = "Toggle" /\ ~o.auto /\ Fault = "Resurrect")
              THEN s.at ELSE Arm(o,t,s.at)
        v == [s EXCEPT !.time = t, !.o = o, !.at = at]
        valid == CASE ~allow -> v.o = s.o /\ at = s.at
                   [] kind = "Start" -> o = [s.o EXCEPT !.phase = "Active"]
                           /\ (IF s.o.auto THEN at = Min(s.at,t+Minute) ELSE at = 0)
                   [] kind = "Toggle" -> o = [s.o EXCEPT !.auto = ~@] /\ Scheduled(v)
                   [] OTHER -> o = s.o /\ at = s.at
    IN /\ s.at = 0 \/ t < s.at
       /\ Observe(v,IF allow THEN kind ELSE "Denied",valid)

\* Cancellation clears the swap bound. A long delay cannot strand the next daily check.
CancelDelay ==
    /\ s.o.phase = "Delay" /\ ~s.busy /\ s.time + 30 < s.at
    /\ LET t == s.time + 30
           o == [s.o EXCEPT !.phase = "Idle", !.swap = 0]
           due == IF o.last = 0 THEN t+Minute ELSE Max(t+Minute,o.last+Day)
           v == [s EXCEPT !.time = t, !.o = o,
                       !.at = IF Fault = "Cancel" THEN s.at ELSE Arm(o,t,s.at)]
       IN Observe(v,"Cancel",v.at = Min(s.at,due) /\ v.o.command = s.o.command)

\* A manual command can inherit a pending timer but a timer that reaches
\* that command goes silent. Only terminal manual settlement resumes polling.
ManualDone ==
    /\ s.o.phase = "Manual" /\ (s.at = 0 \/ s.time + 10 < s.at)
    /\ LET t == s.time + 10
           o == [s.o EXCEPT !.phase = "Idle", !.command = 0]
           v == [s EXCEPT !.time = t, !.o = o,
                       !.at = IF Fault = "Silent" THEN s.at ELSE Arm(o,t,s.at)]
       IN Observe(v,"ManualDone",IF s.at = 0 THEN Scheduled(v) ELSE v.at = s.at)

\* KEEP restores work after dispatch quiesces.
Restore ==
    /\ ~s.busy
    /\ LET t == s.time + 30
           o == IF Fault = "Forget" THEN [s.o EXCEPT !.command = 0] ELSE s.o
           v == [s EXCEPT !.time = t, !.o = o, !.at = Arm(o,t,0), !.paused = FALSE]
       IN Observe(v,"Keep",v.o = s.o /\ Scheduled(v))

\* A due timer may reach the executor after pause. The prior task has
\* already been consumed. Busy means a worker is still awaiting a reply,
\* even when the new wake is later than the lease. A daily check can fail
\* to start (no routes, or collection period not due).
Due(o,t) == o.phase = "Idle" /\ (o.last = 0 \/ t - o.last >= Day)
Fire(lag,eligible) ==
    /\ s.at # 0
    /\ LET t == s.at + lag
           enabled == s.o.auto /\ (~s.paused \/ Fault = "Paused")
                      /\ (~s.busy \/ Fault = "Overlap")
           check == enabled /\ Due(s.o,t)
           \* A scan at end of phase 1 changes phase in take(), before arm.
           o == CASE check -> [s.o EXCEPT !.last = t,
                                         !.phase = IF eligible THEN "Active" ELSE @]
                  [] enabled /\ s.o.phase = "Scan" ->
                       [s.o EXCEPT !.phase = "Delay", !.swap = t + 300]
                  [] enabled /\ s.o.phase = "Delay" /\ t >= s.o.swap ->
                       [s.o EXCEPT !.phase = "Active"]
                  [] OTHER -> s.o
           work == enabled /\ o.phase = "Active"
           sent == work /\ Dispatched(TRUE,0,TRUE,TRUE)
           at == IF Fault = "CatchUp" /\ lag > 0 THEN s.at + Minute ELSE Arm(o,t,0)
           v == [s EXCEPT !.o = o, !.time = t, !.at = at,
                       !.busy = @ \/ sent, !.pending = @ \/ sent,
                       !.sent = IF sent THEN @+1 ELSE @]
           valid == CASE s.paused \/ s.busy \/ s.o.phase = "Manual" -> ~sent /\ v.o = s.o
                      [] Due(s.o,t) -> v.o.last = t /\ (sent = eligible)
                      [] s.o.phase = "Scan" -> ~sent /\ o.phase = "Delay" /\ o.swap = t+300
                      [] s.o.phase = "Delay" /\ t >= s.o.swap -> sent /\ o.phase = "Active"
                      [] OTHER -> v.o = s.o /\ (sent = (s.o.phase = "Active"))
           label == CASE s.paused -> "Paused"
                      [] s.busy -> "Waiting"
                      [] lag > 0 -> "Late"
                      [] check -> "Daily"
                      [] OTHER -> "Fire"
       IN Observe(v,label,valid /\ Scheduled(v) /\ v.o.auto = s.o.auto)

\* A terminal timer rejection before the first await rolls back the task.
\* SDK removal drops its capture outside the task table. Assume that this
\* terminal callback can run. Transient SDK retries are not counted here.
Drop ==
    /\ s.at # 0
    /\ LET t == s.at + 15
           prior == [s EXCEPT !.time = t, !.at = 0]
           staged == [prior EXCEPT !.busy = TRUE, !.sent = @+1]
           old == Commit(prior,staged,FALSE,TRUE)
           v == [old EXCEPT !.at = IF Fault = "NoDrop" THEN 0 ELSE Arm(old.o,t,0)]
       IN Observe(v,"Dropped",v.o = s.o /\ v.sent = s.sent /\ v.busy = s.busy /\ Scheduled(v))

\* The successor timer was installed before suspension. If the callback
\* cannot run, neither the receiver nor the timer can assume completion.
Release(v) == [v EXCEPT !.busy = FALSE, !.answered = @+1]
Reply(outcome) ==
    /\ s.pending
    /\ LET consumed == [s EXCEPT !.pending = FALSE]
           done == [Release(consumed) EXCEPT !.o.phase = "Scan", !.o.command = 0]
           v == HandleResponse(consumed,done,Release,outcome # "Missing",outcome = "OK",TRUE)
       IN Observe(v,outcome,v.at = s.at /\ (outcome = "OK" \/ v.o = s.o)
                       /\ (outcome # "Missing" \/ v = consumed))

Next == \/ /\ remaining > 0
           /\ \/ \E kind \in {"Repeat","Toggle","Start"}, auth \in BOOLEAN : Edit(kind,auth)
              \/ ManualDone
              \/ CancelDelay
              \/ Restore
              \/ Observe([s EXCEPT !.paused = ~@],"PauseSwitch",TRUE)
              \/ \E lag \in {0,4*Day}, ready \in BOOLEAN : Fire(lag,ready)
              \/ Drop
              \/ \E outcome \in {"OK","Trap","Missing"} : Reply(outcome)
        \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
SafeWake ==
    /\ correct
    /\ (s.at # 0 => s.o.auto)
    /\ (s.o.auto /\ s.o.phase # "Manual" => s.at # 0)
    /\ (s.at = 0 \/ s.at > s.time)
    /\ (s.pending => s.busy)
    /\ s.sent = s.answered + (IF s.busy THEN 1 ELSE 0)
    /\ (event # "Init" \/ s.o.phase = "Manual" \/ Scheduled(s))
NeverCancel == ~(event = "Cancel" /\ s.at = Now+Day /\ s.time = Now+30)
NeverSilent == ~(s.o.phase = "Manual" /\ s.at = 0 /\ event = "Fire")
NeverDone == ~(event = "ManualDone" /\ s.at = s.time + Minute /\ s.time > Now + Minute)
NeverLate == ~(event = "Late" /\ s.o.last = s.time /\ s.at = s.time+Day)
NeverWait == ~(event = "Waiting" /\ s.busy /\ s.sent = 1)
NeverPause == ~(event = "Paused" /\ s.o.last = 0 /\ s.o.phase = "Idle")
NeverKeep == ~(event = "Keep" /\ s.o.command = 7 /\ s.at > 0)
NeverRepeat == ~(event = "Repeat" /\ s.at = Now+Minute /\ s.time = Now+30)
NeverStart == ~(event = "Start" /\ s.o.last = Now /\ s.at = s.time+Minute)
NeverDisable == ~(event = "Toggle" /\ ~s.o.auto /\ s.at = 0)
NeverDropped == ~(event = "Dropped" /\ s.at = s.time+Minute)
NeverTrap == ~(event = "Trap" /\ ~s.busy /\ s.at > 0)
NeverDaily == ~(event = "Daily" /\ s.o.last = s.time /\ s.busy)
NeverSwap == ~(event = "Fire" /\ s.o.phase = "Active" /\ s.busy /\ s.time = s.o.swap)
NeverMissing == ~(event = "Waiting" /\ ~s.pending /\ s.busy)
NeverDenied == ~(event = "Denied" /\ s.o.phase = "Active" /\ s.busy)
=============================================================================
