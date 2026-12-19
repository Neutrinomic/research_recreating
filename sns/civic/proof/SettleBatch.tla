--------------------------- MODULE SettleBatch ---------------------------
EXTENDS Naturals, FiniteSets
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES waiting, held, done, event
vars == <<waiting, held, done, event>>
Buyers == 1..4
Limit == 3
Slice == 2
Init == waiting = Buyers /\ held = {} /\ done = {} /\ event = "Initial"
\* Begin work only on an already committed book. The timer takes the
\* first two waiting ranks, stopping at the first backpressure signal.
Min(a,b) == IF a < b THEN a ELSE b
Before(i) == Cardinality({j \in waiting : j < i})
Tick ==
    LET room == Limit - Cardinality(held)
        count == IF Fault = "Overbook" THEN Slice ELSE Min(room,Slice)
        chosen == {i \in waiting : Before(i) < count}
        removed == IF Fault = "Skip" THEN {i \in waiting : Before(i) < Slice} ELSE chosen
    IN /\ \E ok \in BOOLEAN :
          /\ waiting' = IC!Commit(waiting,waiting \ removed,ok,TRUE)
          /\ held' = IC!Commit(held,held \cup chosen,ok,TRUE)
          /\ event' = IF ~ok THEN "Trap" ELSE IF room = 0 THEN "Full"
                      ELSE IF room = 1 THEN "One" ELSE "Batch"
       /\ UNCHANGED done
Public(i) ==
    /\ i \in waiting /\ Cardinality(held) < Limit
    /\ waiting' = waiting \ {i} /\ held' = held \cup {i}
    /\ event' = "Public" /\ UNCHANGED done
Receipt(i) ==
    /\ i \in held /\ held' = held \ {i}
    /\ done' = done \cup {i} /\ UNCHANGED waiting /\ event' = "Confirmed"
Next == Tick \/ (\E i \in Buyers : Public(i) \/ Receipt(i))
Spec == Init /\ [][Next]_vars
BatchSafe ==
    /\ waiting \cup held \cup done = Buyers
    /\ Cardinality(waiting) + Cardinality(held) + Cardinality(done) = 4
    /\ Cardinality(held) <= Limit
NeverBatch == ~(event = "Batch" /\ held = {1,2})
NeverMixed == ~(event = "One" /\ held = {1,2,4})
NeverRefused == ~(event = "Full" /\ waiting = {4})
NeverRecovered == ~(event = "One" /\ 4 \in held /\ 1 \in done /\ waiting = {})
NeverDone == done # Buyers
NeverTrap == ~(event = "Trap" /\ waiting = Buyers)
==========================================================================
