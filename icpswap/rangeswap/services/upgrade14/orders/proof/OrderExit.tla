------------------------------ MODULE OrderExit ------------------------------
EXTENDS Naturals
CONSTANT Fault
VARIABLES up, dust, s
vars == <<up,dust,s>>
\* A locked position spans [2,6) with limit 4. The parent KEEP protocol
\* discharges the checks between capture and verified restoration.
Far(t) == IF up THEN t >= 6 ELSE t < 2
Match(t) == IF Fault = "Limit" THEN (IF up THEN t >= 4 ELSE t <= 4) ELSE Far(t)
Live == s.order \in {"Resting","Selected","Executing"}
Init ==
    /\ up \in BOOLEAN /\ dust \in {1,2}
    /\ s = [stage |-> "C13", order |-> "Resting", tick |-> IF up THEN 1 ELSE 7,
            generation |-> 0, bounced |-> FALSE, stale |-> FALSE, denied |-> FALSE,
            exits |-> 0, free |-> 0, reserved |-> 0, paid |-> 0, blocks |-> 0,
            bad |-> FALSE]
Advance(x) == s'=x /\ UNCHANGED <<up,dust>>
Swap ==
    /\ s.stage \in {"C13","C14"} /\ Live
    /\ \E t \in {1,2,4,5,6,7} :
         Advance([s EXCEPT !.tick=t, !.order=IF s.order="Resting" /\ Match(t)
                                            THEN "Selected" ELSE s.order])
Begin ==
    /\ s.stage \in {"C13","C14"} /\ s.order="Selected" /\ s.generation < 2
    /\ Advance([s EXCEPT !.order="Executing", !.generation=@+1])
Capture ==
    /\ s.stage="C13"
    /\ Advance([s EXCEPT !.stage=IF s.order="Resting" \/ Fault="Queued"
                                THEN "Frozen" ELSE "Rejected"])
Restore ==
    /\ s.stage="Frozen"
    /\ Advance([s EXCEPT !.stage="C14"])
\* One terminal receipt has two asset projections. A gross 5 leg pays a
\* fee of 2. A second leg at or below 2 remains spendable in the pool.
Burn(kind,ok) ==
    Advance([s EXCEPT !.order=kind, !.exits=@+1, !.bad=(~ok \/ ~Live),
                      !.free=IF Fault="TrapDust" THEN 0 ELSE dust,
                      !.reserved=IF Fault="NoReserve" THEN 0 ELSE 5])
Cancel ==
    /\ s.stage="C14"
    /\ (s.order="Resting" \/ (Fault="CancelWorker" /\ s.order="Executing")
        \/ (Fault="Twice" /\ s.order="Filled" /\ s.exits=1))
    /\ \E owner \in BOOLEAN :
         IF owner \/ Fault="Stranger" THEN Burn("Canceled",owner /\ s.order="Resting")
         ELSE Advance([s EXCEPT !.denied=TRUE])
Execute ==
    /\ s.stage="C14" /\ s.order="Executing"
    /\ \E token \in 1..s.generation :
         IF token # s.generation /\ Fault # "Stale"
         THEN Advance([s EXCEPT !.stale=TRUE])
         ELSE IF Match(s.tick) \/ Fault="NoRecheck"
              THEN Burn("Filled",Far(s.tick) /\ token=s.generation)
              ELSE Advance([s EXCEPT !.order="Resting", !.bounced=TRUE])
Pay ==
    /\ s.reserved=5 \/ (Fault="Replay" /\ s.blocks=1)
    /\ Advance([s EXCEPT !.reserved=0, !.paid=@+3, !.blocks=@+1])
Next == Swap \/ Begin \/ Capture \/ Restore \/ Cancel \/ Execute \/ Pay \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
UniqueExit ==
    /\ ~s.bad /\ s.exits <= 1 /\ s.blocks <= 1
    /\ (s.stage="Frozen" => s.order="Resting")
    /\ (s.order="Resting" => ~Far(s.tick))
    /\ (Live => s.exits=0 /\ s.free=0 /\ s.reserved=0 /\ s.blocks=0)
    /\ (~Live => s.stage="C14" /\ s.exits=1 /\ s.free=dust
                  /\ s.reserved + s.paid + 2*s.blocks = 5)
    /\ (s.order="Filled" => Far(s.tick))
    /\ (s.order="Canceled" => ~Far(s.tick))
    /\ (s.bounced => s.stage="C14" /\ s.generation>0)
NeverUpper == ~(up /\ s.tick=6 /\ s.order="Filled" /\ s.paid=3)
NeverLower == ~(~up /\ s.tick=1 /\ s.order="Filled" /\ s.paid=3)
NeverLimit == ~(s.stage="C14" /\ s.tick=4 /\ s.order="Resting")
NeverEquality == ~(~up /\ s.tick=2 /\ s.bounced /\ s.order="Resting")
NeverCanceled == ~(s.bounced /\ s.order="Canceled" /\ s.paid=3 /\ s.free=2)
NeverFresh == ~(s.bounced /\ s.stale /\ s.order="Filled" /\ s.free=1)
NeverDenied == ~(s.denied /\ s.order="Resting" /\ s.exits=0)
NeverSelected == ~(s.stage="Rejected" /\ s.order="Selected")
NeverExecuting == ~(s.stage="Rejected" /\ s.order="Executing")
=============================================================================
