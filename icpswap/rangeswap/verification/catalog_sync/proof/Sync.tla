------------------------------ MODULE Sync ------------------------------
EXTENDS Naturals, Sequences
CONSTANT Fault
VARIABLES scenario, mismatch, pc, trace, cursor, revision, stamp, calls
vars == <<scenario,mismatch,pc,trace,cursor,revision,stamp,calls>>
\* Fixed principal order, intentionally unsorted. 7 can be stuck, 2 is
\* busy for two visits, 9 is retired and still has work to publish.
Cases == {"Empty","Zero","Preview","Missing","Offline","Unknown","Rejected",
          "Unreadable","Clean","FeedOnly","BadSource","Revoked","Readded","Outsider"}
Order == IF scenario="Empty" THEN <<>> ELSE <<7,2,9>>
Budget == IF scenario="Zero" THEN 0 ELSE 6
Apply == scenario # "Preview"
Turn == Len(trace)
Pool == IF Turn=0 THEN 0 ELSE trace[Turn]
Job(i) == IF i=1 THEN "refresh" ELSE "ingest"
None == [method |-> "none", tries |-> 0, rows |-> 0, result |-> "skip"]
Blank == <<None,None>>
\* Exact observations of pool, two ordered ledgers, registry, tier, creation.
Expected == <<Pool,21,22,23,3000,Pool+100>>
Source(i) == IF scenario="BadSource" /\ Pool=7 /\ i=2
             THEN [Expected EXCEPT ![mismatch]=999] ELSE Expected
Known == ~(Pool=7 /\ scenario \in {"Missing","Offline"})
Member == scenario#"Outsider" /\ revision#2
\* Separate dirty snapshot and feed decisions. A failed operation does not
\* imply that its sibling operation has completed or should be skipped.
Need(i) == CASE Pool=2 -> TRUE
             [] Pool=9 -> i=1
             [] scenario="Clean" -> FALSE
             [] scenario="FeedOnly" -> i=2
             [] OTHER -> TRUE
Eligible(i) == Apply /\ Known /\ Member /\ stamp=revision /\ Source(i)=Expected /\ Need(i)
Reply(i) == CASE Pool=7 /\ scenario="Unknown" /\ i=1 -> "unknown"
              [] Pool=7 /\ scenario="Rejected" /\ i=2 -> "rejected"
              [] OTHER -> "ok"
\* The first busy visit advances one page. Another visit can finish.
Readback(i) == CASE Pool=7 /\ scenario="Unreadable" -> "unknown"
                 [] Pool=2 /\ Turn=2 -> "progress"
                 [] OTHER -> "complete"
CanCall(i) ==
    /\ (Apply \/ Fault="Preview") /\ (Known \/ Fault="Missing") /\ Member
    /\ (stamp=revision \/ Fault="Stale") /\ (Source(i)=Expected \/ Fault="Source")
    /\ (Need(i) \/ Fault="Clean")
Effect(i) ==
    IF ~CanCall(i) THEN None
    ELSE LET outcome == IF Reply(i)#"ok" THEN Reply(i)
                         ELSE IF Fault="AssumeDone" THEN "complete" ELSE Readback(i)
         IN [method |-> IF Fault="Scope" THEN "acknowledge" ELSE Job(i),
             tries |-> IF (Fault="Retry" /\ outcome \in {"unknown","rejected"}) THEN 2 ELSE 1,
             rows |-> IF Fault="Oversize" THEN 9 ELSE 8, result |-> outcome]
Init ==
    /\ scenario \in Cases
    /\ mismatch \in (IF scenario="BadSource" THEN 1..6 ELSE {1})
    /\ pc="next" /\ trace= <<>> /\ cursor=1 /\ revision=1 /\ stamp=0 /\ calls=Blank
Begin ==
    /\ pc="next" /\ Order # <<>> /\ (Turn<Budget \/ Fault="Overrun")
    /\ trace'=Append(trace,Order[cursor]) /\ stamp'=revision /\ calls'=Blank
    /\ pc'="snapshot"
    /\ UNCHANGED <<scenario,mismatch,cursor,revision>>
Snapshot ==
    /\ pc="snapshot" /\ calls'=[calls EXCEPT ![1]=Effect(1)] /\ pc'="check"
    /\ UNCHANGED <<scenario,mismatch,trace,cursor,revision,stamp>>
\* Authority can change after the first dispatch. Removing then adding the
\* same principal is represented by two consecutive policy revisions.
Recheck ==
    /\ pc="check" /\ pc'="feed"
    /\ revision'=IF Turn=1 /\ scenario \in {"Revoked","Readded"} THEN 2 ELSE revision
    /\ UNCHANGED <<scenario,mismatch,trace,cursor,stamp,calls>>
Readd ==
    /\ pc="feed" /\ scenario="Readded" /\ revision=2 /\ revision'=3
    /\ UNCHANGED <<scenario,mismatch,pc,trace,cursor,stamp,calls>>
Feed ==
    /\ pc="feed" /\ ~(scenario="Readded" /\ revision=2)
    /\ calls'=[calls EXCEPT ![2]=Effect(2)] /\ pc'="finish"
    /\ UNCHANGED <<scenario,mismatch,trace,cursor,revision,stamp>>
Finish ==
    /\ pc="finish" /\ pc'="next"
    /\ cursor'=IF (Fault="Stuck" /\ (calls[1].result="unknown" \/ ~Known))
               THEN cursor ELSE 1+(cursor % Len(Order))
    /\ UNCHANGED <<scenario,mismatch,trace,revision,stamp,calls>>
Stop ==
    /\ pc="next" /\ (Order= <<>> \/ Turn=Budget) /\ pc'="done"
    /\ UNCHANGED <<scenario,mismatch,trace,cursor,revision,stamp,calls>>
Next == Begin \/ Snapshot \/ Recheck \/ Readd \/ Feed \/ Finish \/ Stop \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
Checked(i) ==
    IF ~Eligible(i) THEN calls[i]=None
    ELSE /\ calls[i].method=Job(i) /\ calls[i].tries=1 /\ calls[i].rows \in 1..8
         /\ calls[i].result=(IF Reply(i)="ok" THEN Readback(i) ELSE Reply(i))
FairVisit ==
    /\ Turn<=Budget
    /\ IF Order= <<>> THEN trace= <<>>
       ELSE /\ \A i \in 1..Turn : trace[i]=Order[1+((i-1)%Len(Order))]
            /\ (pc="done" => Turn=Budget)
    /\ (pc="check" => Checked(1))
    /\ (pc="finish" => Checked(2))
    /\ calls[1].tries+calls[2].tries<=2
    /\ (pc="snapshot" => stamp=revision /\ calls=Blank)
NeverEmpty == ~(pc="done" /\ scenario="Empty" /\ Turn=0)
NeverMissing == ~(pc="finish" /\ scenario="Missing" /\ Turn=1 /\ calls=Blank)
NeverBusy == ~(pc="finish" /\ scenario="Unknown" /\ Turn=2 /\ calls[1].result="progress"
               /\ calls[2].result="progress")
NeverFinish == ~(pc="finish" /\ scenario="Unknown" /\ Turn=5 /\ calls[2].result="complete")
NeverRetired == ~(pc="finish" /\ Pool=9 /\ calls[1].tries=1 /\ calls[2]=None)
NeverClean == ~(pc="finish" /\ scenario="Clean" /\ Turn=1 /\ calls=Blank)
NeverIndependent == ~(pc="finish" /\ scenario="Unknown" /\ Turn=1
                      /\ calls[1].result="unknown" /\ calls[2].method="ingest")
NeverBlocked == ~(pc="finish" /\ scenario="Readded" /\ stamp=1 /\ revision=3 /\ calls[2]=None)
NeverFresh == ~(pc="finish" /\ scenario="Readded" /\ stamp=3 /\ Turn=2 /\ calls[2].tries=1)
NeverPreview == ~(pc="done" /\ scenario="Preview" /\ Turn=6 /\ calls=Blank)
NeverRejected == ~(pc="finish" /\ scenario="Rejected" /\ calls[2].result="rejected")
NeverChanged == ~(pc="finish" /\ scenario="BadSource" /\ mismatch=4 /\ calls[1].tries=1 /\ calls[2]=None)
=============================================================================
