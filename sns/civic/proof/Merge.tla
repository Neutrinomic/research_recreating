------------------------------- MODULE Merge ------------------------------
EXTENDS Naturals
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES request, mode, age, stake, free, paid, held, added, phase, blocked,
          seat, revision, receipt, target, returning, approval
vars == <<request,mode,age,stake,free,paid,held,added,phase,blocked,
          seat,revision,receipt,target,returning,approval>>
Initial == 13
Fee == 2
Old == 10
Age == IF mode = "Locked" THEN 8 ELSE 0
Base(p) == [p |-> p, enabled |-> TRUE, owner |-> TRUE, current |-> TRUE,
              exclusive |-> TRUE, room |-> TRUE]
Cases == {Base(p) : p \in {0,1,16,23,24,33,50,100,101}} \cup
         {[Base(50) EXCEPT !.enabled = FALSE], [Base(50) EXCEPT !.owner = FALSE],
          [Base(50) EXCEPT !.current = FALSE], [Base(50) EXCEPT !.exclusive = FALSE],
          [Base(50) EXCEPT !.room = FALSE]}
Amount == (Initial * request.p) \div 100
Eligible == /\ request.p \in 1..100 /\ Amount > Fee
            /\ request.enabled /\ request.owner /\ request.current /\ request.exclusive /\ request.room
Guard ==
    /\ (request.p \in 1..100 \/ Fault = "Percent")
    /\ (Amount > Fee \/ (Fault = "Minimum" /\ Amount = Fee))
    /\ (request.enabled \/ Fault = "Fixed") /\ (request.owner \/ Fault = "Caller")
    /\ (request.current \/ Fault = "Replay") /\ (request.exclusive \/ Fault = "Busy")
    /\ (request.room \/ Fault = "Capacity")
Init ==
    /\ request \in Cases /\ mode \in {"Locked","Dissolving","Dissolved"}
    /\ age = Age /\ stake = Old /\ free = Initial /\ held = 0 /\ added = 0
    /\ paid = 0 /\ receipt = FALSE /\ target = "Stake" /\ approval = 0
    /\ phase = "Review" /\ revision = 0 /\ seat = Old /\ blocked = FALSE /\ returning = FALSE
Book ==
    /\ phase = "Review" /\ Guard
    /\ approval' = IF Fault = "Round" THEN (Initial * request.p + 99) \div 100 ELSE Amount
    /\ held' = approval' /\ free' = free - held'
    /\ revision' = revision + 1 /\ phase' = "Ready"
    /\ target' = IF Fault = "Route" THEN "Other" ELSE "Stake"
    /\ blocked' = (Fault # "Unlocked")
    /\ UNCHANGED <<request,mode,age,stake,paid,added,seat,receipt,returning>>
Award ==
    /\ phase \in {"Ready","Unknown","Proof","Refused"} /\ added = 0
    /\ added' = 3 /\ free' = free + 3 /\ revision' = revision + 1
    /\ UNCHANGED <<request,mode,age,stake,paid,held,phase,blocked,seat,receipt,target,returning,approval>>
Send ==
    /\ phase = "Ready"
    /\ phase' \in {"Unknown","Proof","Refused"}
    /\ paid' \in (CASE phase' = "Proof" -> {approval}
                     [] phase' = "Unknown" -> {0,approval} [] OTHER -> {0})
    /\ receipt' = (phase' = "Proof")
    /\ UNCHANGED <<request,mode,age,stake,free,held,added,blocked,seat,revision,target,returning,approval>>
Evidence ==
    /\ phase = "Unknown"
    /\ (paid = approval \/ Fault = "Forged")
    /\ receipt' = TRUE /\ phase' = "Proof"
    /\ UNCHANGED <<request,mode,age,stake,free,paid,held,added,blocked,seat,revision,target,returning,approval>>
Retry ==
    /\ phase = "Unknown"
    /\ paid' = IF Fault = "Repeat" THEN paid + approval ELSE approval
    /\ phase' = "Proof" /\ receipt' = TRUE
    /\ UNCHANGED <<request,mode,age,stake,free,held,added,blocked,seat,revision,target,returning,approval>>
Refund ==
    /\ (phase = "Refused" \/ (Fault = "Ambiguous" /\ phase = "Unknown"))
    /\ free' = free + held /\ held' = 0 /\ blocked' = FALSE /\ revision' = revision + 1
    /\ phase' = "Cancelled" /\ returning' = TRUE
    /\ UNCHANGED <<request,mode,age,stake,paid,added,seat,receipt,target,approval>>
Credit ==
    /\ phase = "Proof" /\ receipt
    /\ stake' = stake + approval /\ held' = 0 /\ blocked' = FALSE /\ phase' = "Done"
    /\ seat' = IF Fault = "Frozen" THEN stake' ELSE seat
    /\ age' = ((IF Fault = "Cap" /\ age > 4 THEN 4 ELSE age) * Old) \div stake'
    /\ free' = IF Fault = "Replace" THEN Initial - approval ELSE free
    /\ revision' = revision + 1
    /\ UNCHANGED <<request,mode,paid,added,receipt,target,returning,approval>>
Next == Book \/ Award \/ Send \/ Evidence \/ Retry \/ Refund \/ Credit \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
Ongoing == phase \in {"Ready","Unknown","Proof","Refused"}
Safe ==
    /\ (phase # "Review" => Eligible /\ approval = Amount /\ revision > 0)
    /\ target = "Stake" /\ paid \in {0,approval} /\ (receipt => paid = approval)
    /\ (returning => paid = 0)
    /\ blocked = Ongoing /\ held = (IF Ongoing THEN approval ELSE 0)
    /\ free + held + stake = Initial + added + Old
    /\ seat = Old /\ age = (Age * Old) \div stake
    /\ (phase = "Done" => receipt /\ stake = Old + paid)
NeverSplit == ~(phase = "Done" /\ request.p = 33 /\ free = 9)
NeverAll == ~(phase = "Done" /\ free = 0 /\ mode = "Dissolved")
NeverEdge == ~(phase = "Done" /\ approval = 3 /\ age = 6)
NeverClock == ~(phase = "Done" /\ mode = "Dissolving" /\ age = 0)
NeverProof == ~(phase = "Unknown" /\ paid > 0 /\ added > 0)
NeverReturn == ~(phase = "Cancelled" /\ free = Initial + 3)
NeverAdded == ~(phase = "Done" /\ free = 3 /\ request.p = 100)
============================================================================
