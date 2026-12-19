--------------------------- MODULE IndexedBook ---------------------------
EXTENDS Naturals, Sequences, FiniteSets
CONSTANT Bug
VARIABLES history, reserved, blocks, high
v == <<history, reserved, blocks, high>>
Owners == 1..2
Ledger == 1..2
Receipt == Ledger \X (0..1)
Init == /\ history = <<>> /\ blocks = {} /\ reserved = [u \in Owners |-> 0]
        /\ high = [u \in Owners |-> 0]
Admit(u,n,l) ==
    /\ Len(history) < 3 /\ n > high[u]
    /\ history' = Append(history,[user |-> u, id |-> n, asset |-> l, state |-> "Sent", receipt |-> 2])
    /\ reserved' = [reserved EXCEPT ![u] = @ + 2]
    /\ high' = [high EXCEPT ![u] = n]
    /\ UNCHANGED blocks
Change(i,answer,b) ==
    LET old == history[i]
        key == <<old.asset,b>>
    IN /\ old.state \in {"Sent","Unknown"}
       /\ (answer # "Unknown" \/ old.state = "Sent")
       /\ (answer = "Paid" => (Bug = "Reuse" \/ key \notin blocks))
       /\ history' = [history EXCEPT ![i].state = answer, ![i].receipt = IF answer="Paid" THEN b ELSE 2]
       /\ blocks' = (IF answer="Paid" THEN blocks \cup {key} ELSE blocks)
       /\ reserved' = (IF answer="Unknown" /\ Bug # "Early" THEN reserved
                         ELSE [reserved EXCEPT ![old.user] = @ - 2])
       /\ UNCHANGED high
Next == \/ \E u \in Owners, n \in 1..2, l \in Ledger : Admit(u,n,l)
        \/ \E i \in DOMAIN history, answer \in {"Paid","Unknown","Refused"}, b \in 0..1 : Change(i,answer,b)
        \/ UNCHANGED v
Spec == Init /\ [][Next]_v
Paid == {i \in DOMAIN history: history[i].state="Paid"}
Pending(u) == {i \in DOMAIN history: history[i].user=u /\ history[i].state \in {"Sent","Unknown"}}
SafeIndex ==
    /\ \A u \in Owners: reserved[u] = 2 * Cardinality(Pending(u))
    /\ \A i \in DOMAIN history: history[i].id <= high[history[i].user]
    /\ blocks = {<<history[i].asset,history[i].receipt>>:i \in Paid}
    /\ Cardinality(blocks) = Cardinality(Paid)
NeverIndependent == ~(<<1,0>> \in blocks /\ <<2,0>> \in blocks)
NeverHeld == ~(\E i \in DOMAIN history: history[i].state="Unknown" /\ Cardinality(Paid)>0)
NeverDrained == ~(Len(history)=3 /\ reserved[1]+reserved[2]=0)
=============================================================================
