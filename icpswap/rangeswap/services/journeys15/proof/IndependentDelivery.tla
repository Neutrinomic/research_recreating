----------------------- MODULE IndependentDelivery -----------------------
EXTENDS Naturals
CONSTANT Fault
VARIABLE s
vars == <<s>>
Init ==
    \* Start after the timed settlement. The three delivery cursors are new.
    s = [phase |-> "idle", confirmed |-> 0, copies |-> 0, volume |-> 0,
         saved |-> 0, private |-> 0, wrong |-> FALSE, accepted |-> FALSE, retry |-> FALSE,
         gross |-> 11, paid |-> 9, fee |-> 2]

Push ==
    /\ s.phase = "idle"
    /\ s' = [s EXCEPT !.phase = "sent"]
Transport ==
    /\ s.phase = "sent"
    /\ s' = [s EXCEPT !.phase = "paused", !.confirmed = IF Fault="Frame" THEN 1 ELSE @]
Apply ==
    /\ s.phase = "paused"
    /\ s' = [s EXCEPT !.phase = "committed", !.copies = 1]
Confirm ==
    /\ s.phase = "committed"
    /\ s' = [s EXCEPT !.phase = "done", !.confirmed = 1]
Import ==
    /\ s.volume = 0
    /\ s' = [s EXCEPT !.volume = 20000]
Save ==
    /\ s.volume = 20000 /\ s.saved = 0
    /\ s' = [s EXCEPT !.saved = 1, !.private = IF Fault="Catalog" THEN 6 ELSE @,
              !.paid = IF Fault="Transfer" THEN 18 ELSE @,
              !.gross = IF Fault="Credit" THEN 0 ELSE @]
Reject ==
    /\ ~s.wrong /\ s.private=0
    /\ s' = [s EXCEPT !.wrong = TRUE, !.private = IF Fault="Generation" THEN 6 ELSE @]
Backup ==
    /\ s.wrong /\ s.private=0
    /\ s' = [s EXCEPT !.private = 6, !.accepted = TRUE, !.confirmed = IF Fault="Private" THEN 1 ELSE @]
Repeat ==
    /\ s.saved=1 /\ s.private=6 /\ ~s.retry
    /\ s' = [s EXCEPT !.retry = TRUE, !.volume = IF Fault="Twice" THEN 40000 ELSE @,
              !.copies = IF Fault="Duplicate" THEN @+1 ELSE @]

\* A private cursor can move from zero only on the accepted backup step.
Next == Push \/ Transport \/ Apply \/ Confirm \/ Import \/ Save \/ Reject \/ Backup \/ Repeat \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
IndependentDelivery ==
    /\ s.gross=11 /\ s.paid=9 /\ s.fee=2 /\ s.paid+s.fee=s.gross
    /\ s.confirmed=(IF s.phase="done" THEN 1 ELSE 0)
    /\ s.copies=(IF s.phase \in {"committed","done"} THEN 1 ELSE 0)
    /\ s.volume \in {0,20000} /\ (s.saved=1 => s.volume=20000)
    /\ s.private \in {0,6} /\ (s.private=6 => s.wrong /\ s.accepted)
NeverFrame == ~(s.phase="paused" /\ s.confirmed=0 /\ s.copies=0)
NeverIndependent == ~(s.phase="paused" /\ s.saved=1 /\ s.private=6 /\ s.retry)
NeverRejected == ~(s.wrong /\ s.private=0 /\ s.saved=1)
NeverCommitted == ~(s.copies=1 /\ s.confirmed=0)
NeverComplete == ~(s.confirmed=1 /\ s.retry /\ s.private=6 /\ s.saved=1)
NeverOnlyPrivate == ~(s.phase="idle" /\ s.volume=0 /\ s.private=6)
=============================================================================
