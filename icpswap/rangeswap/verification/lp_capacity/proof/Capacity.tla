------------------------------ MODULE Capacity ------------------------------
EXTENDS Naturals, FiniteSets
CONSTANT Fault
VARIABLE x
v == <<x>>
(* Mint IDs never recycle. 1 and 2 have identical boundaries, 3 and 4
   share an interior boundary. The predecessor starts with a claim already
   reserved. A migrated owner keeps the physical inventory, at-most-once
   delivery, approval history and owner/id and initialized-tick indexes. *)
Ids == 1..4
People == {"A","B"}
Bounds(i) == IF i < 3 THEN {1,2} ELSE {i-1,i}
ByOwner(live,owner) == {<<owner[i],i>> : i \in live}
Ticks(live) == UNION {Bounds(i) : i \in live}
Capacity == 3
General == 5
Rows == General + Capacity
Init ==
    x = [new |-> FALSE,live |-> {1}, high |-> 1, owner |-> [i \in Ids |-> "A"],
         index |-> {<<"A",1>>}, ticks |-> {1,2}, n |-> 1, owed |-> 1, sent |-> 0,
         wallet |-> 0, closed |-> 0, quote |-> FALSE, crossed |-> 0,
         moved |-> FALSE, refused |-> FALSE, rolled |-> FALSE]
Migrate ==
    /\ ~x.new
    /\ x' = [x EXCEPT !.new = TRUE, !.ticks = Ticks(x.live),
                     !.index = IF Fault = "owner" THEN {} ELSE ByOwner(x.live,x.owner),
                     !.owed = IF Fault = "payout" THEN 0 ELSE @]
Rollback == /\ ~x.new /\ x' = [x EXCEPT !.rolled = TRUE]
Mint ==
    /\ x.new /\ x.n < General /\ Cardinality(x.live) < Capacity /\ x.high < 4
    /\ LET id == x.high + 1
           live == x.live \cup {id}
       IN x' = [x EXCEPT !.live = live, !.ticks = Ticks(live), !.index = ByOwner(live,x.owner),
                         !.n = @ + 1, !.high = id, !.quote = FALSE]
Transfer ==
    /\ x.new /\ x.n < General /\ 1 \in x.live /\ ~x.moved
    /\ LET owner == [x.owner EXCEPT ![1] = "B"]
       IN x' = [x EXCEPT !.moved = TRUE, !.owner = owner, !.index = ByOwner(x.live,owner),
                         !.n = @ + 1, !.quote = FALSE]
Busy ==
    /\ x.new /\ x.n < General /\ Cardinality(x.live) = Capacity
    /\ x' = [x EXCEPT !.refused = TRUE]
Admit ==
    /\ x.new /\ x.n < IF Fault = "reserve" THEN Rows ELSE General
    /\ x' = [x EXCEPT !.n = @ + 1]
Close(i) ==
    /\ x.new /\ i \in x.live /\ x.n < Rows
    /\ LET live == x.live \ {i}
       IN x' = [x EXCEPT !.live = live, !.ticks = Ticks(live), !.index = ByOwner(live,x.owner),
                         !.owed = @ + 1, !.n = @ + 1, !.closed = @ + 1, !.quote = FALSE]
Quote ==
    /\ x.new /\ x.live # {} /\ x.crossed = 0
    /\ x' = [x EXCEPT !.quote = TRUE, !.crossed = IF Fault = "speculative" THEN 1 ELSE 0]
Cross ==
    /\ x.quote /\ x.live # {} /\ x.n < General
    /\ x' = [x EXCEPT !.quote = FALSE, !.crossed = 1, !.n = @ + 1]
Send == /\ x.owed > 0 /\ x.sent = 0
        /\ x' = [x EXCEPT !.sent = 1]
Finish == /\ x.sent = 1 /\ x.owed > 0
          /\ x' = [x EXCEPT !.sent = 0, !.owed = @ - 1, !.wallet = @ + 1]
Next == Migrate \/ Rollback \/ Mint \/ Transfer \/ Busy \/ Admit \/ (\E i \in Ids : Close(i))
        \/ Quote \/ Cross \/ Send \/ Finish \/ UNCHANGED v
Spec == Init /\ [][Next]_v
Storage ==
    /\ x.index = ByOwner(x.live,x.owner) /\ x.ticks = Ticks(x.live)
    /\ x.live \subseteq 1..x.high /\ Cardinality(x.live) <= Capacity
    /\ Cardinality(x.ticks) <= 2 * Cardinality(x.live)
    /\ x.n + Cardinality(x.live) <= Rows
    /\ x.high = Cardinality(x.live) + x.closed
    /\ x.sent <= x.owed /\ x.owed + x.wallet = 1 + x.closed
    /\ x.quote => x.crossed = 0
NeverMigrated == ~(x.new /\ x.sent = 1 /\ x.rolled)
NeverShared == ~(x.new /\ Cardinality(x.live) = 2 /\ Cardinality(x.ticks) = 2 /\ x.moved)
NeverCapacity == ~(x.refused /\ x.high = 4)
NeverExit == ~(x.n = Rows /\ x.closed = Capacity /\ x.owed = 0 /\ x.live = {})
NeverCrossed == ~(x.crossed = 1 /\ x.wallet = 1)
=============================================================================
