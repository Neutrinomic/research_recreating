------------------------------ MODULE Admission ------------------------------
EXTENDS Naturals
CONSTANT Fault
VARIABLE x
v == <<x>>
(* The inherited C10 threshold can cover one close and two withdrawals.
   The new selector needs two closes and both withdrawals. A funding
   outcome releases one unit of pessimistic debt. All units are records. *)
Limit == 10
OldReserve == 3
NewReserve == 4
Row == 2
Init ==
    \E spent \in {0,3,4,5} :
    \E recipient \in {"ready","tail","high"} :
        x = [spent |-> spent, owed |-> 2, taken |-> 0, closed |-> 0, live |-> 1,
             expanded |-> FALSE, old |-> FALSE, historical |-> FALSE, stale |-> FALSE,
             refused |-> FALSE, recovered |-> FALSE, unbacked |-> FALSE,
             recipient |-> recipient, exposed |-> FALSE]
Cost == x.spent + x.owed
Fits(reserve) == Cost + reserve + Row <= Limit
(* Replay of a valid recorded extension. The selector never generates
   this tag in the current release. An older upper-edge request number
   cannot satisfy the new larger margin. *)
Legacy ==
    /\ ~x.old /\ Fits(OldReserve) /\ (~x.expanded \/ Fault = "late")
    /\ x' = [x EXCEPT !.old = TRUE, !.historical = ~Fits(NewReserve),
                     !.stale = x.expanded, !.spent = @ + 1]
Refuse ==
    /\ ~Fits(NewReserve)
    /\ x' = [x EXCEPT !.refused = TRUE]
Expand ==
    /\ Fits(IF Fault = "thin" THEN OldReserve ELSE NewReserve)
    /\ x.live < 2
    /\ x' = [x EXCEPT !.expanded = TRUE, !.spent = @ + 1, !.live = @ + 1,
                     !.recovered = @ \/ x.refused, !.unbacked = ~Fits(NewReserve)]
Transfer ==
    /\ Fits(NewReserve) /\ x.live > 0
    /\ (x.recipient = "ready" \/ Fault = "recipient")
    /\ x' = [x EXCEPT !.expanded = TRUE, !.spent = @ + 1, !.exposed = TRUE]
Settle ==
    /\ x.owed = 2
    /\ x' = [x EXCEPT !.owed = 0, !.spent = @ + 1]
Close ==
    /\ x.live > 0
    /\ x' = [x EXCEPT !.live = @ - 1, !.closed = @ + 1, !.spent = @ + 1]
Withdraw ==
    /\ x.taken < 2 /\ x.owed = 0 /\ x.live = 0
    /\ x' = [x EXCEPT !.spent = @ + 1, !.taken = @ + 1]
Next == Legacy \/ Refuse \/ Expand \/ Transfer \/ Settle \/ Close \/ Withdraw \/ UNCHANGED v
Spec == Init /\ [][Next]_v
Headroom ==
    /\ Cost + x.live + (2 - x.taken) <= Limit
    /\ ~x.stale /\ ~x.unbacked /\ (x.exposed => x.recipient = "ready")
    /\ x.live <= 2 /\ (x.live > 1 => x.expanded)
NeverLegacyEdge == ~(x.historical /\ x.refused)
NeverReactivated == ~x.recovered
NeverFallback == ~(x.refused /\ ~x.expanded /\ x.taken = 2 /\ x.closed = 1)
NeverClosed == ~(x.expanded /\ x.closed = 2 /\ x.taken = 2)
NeverTransferred == ~x.exposed
============================================================================
