----------------------------- MODULE Retention -----------------------------
EXTENDS Naturals, FiniteSets
CONSTANT SkipAuth, IgnoreHead, IgnoreProtection
VARIABLES auth, listed, hidden, ticket, generation, result
vars == <<auth, listed, hidden, ticket, generation, result>>
Copies == {"A1", "A2", "A3", "B1"}
Held == {"A2"}
SamePool(a,b) == (a = "B1") = (b = "B1")
Newer(i) == CASE i = "A1" -> {"A2","A3"} [] i = "A2" -> {"A3"} [] OTHER -> {}
Eligible(i) == /\ i \in listed \ (hidden \cup Held)
               /\ Newer(i) \cap (listed \ hidden) # {}
None == [target |-> "", head |-> 0]
Init ==
    /\ auth = TRUE /\ listed = {} /\ hidden = {} /\ ticket = None
    /\ generation = 0 /\ result = "Idle"
OptIn ==
    /\ auth /\ \E i \in Copies \ listed :
        /\ Newer(i) \cap listed = {}
        /\ listed' = listed \cup {i}
    /\ generation' = generation + 1
    /\ UNCHANGED <<auth, hidden, ticket, result>>
Inspect ==
    /\ result' = IF auth THEN "Listed" ELSE IF SkipAuth THEN "Leak" ELSE "Denied"
    /\ UNCHANGED <<auth, listed, hidden, ticket, generation>>
Plan ==
    /\ auth /\ \E i \in listed : ticket' = [target |-> i, head |-> generation]
    /\ UNCHANGED <<auth, listed, hidden, generation, result>>
Confirm ==
    /\ ticket # None
    /\ LET i == ticket.target
           ok == (auth \/ SkipAuth) /\ (ticket.head = generation \/ IgnoreHead)
                 /\ (Eligible(i) \/ IgnoreProtection)
       IN /\ hidden' = IF ok THEN hidden \cup {i} ELSE hidden
          /\ generation' = IF ok THEN generation + 1 ELSE generation
          /\ result' = CASE ~ok -> IF ticket.head # generation THEN "Stale" ELSE "Denied"
                         [] ~auth -> "Leak"
                         [] ticket.head # generation -> "Raced"
                         [] OTHER -> "Retired"
    /\ ticket' = None /\ UNCHANGED <<listed,auth>>
Role == /\ auth' = ~auth /\ UNCHANGED <<listed, hidden, ticket, generation, result>>
Next == OptIn \/ Inspect \/ Plan \/ Confirm \/ Role
Spec == Init /\ [][Next]_vars
SafeRetention ==
    /\ result \notin {"Leak", "Raced"}
    /\ hidden \subseteq listed \ Held
    /\ \A i \in hidden : \E j \in listed \ hidden : SamePool(i,j) /\ j \in Newer(i)
    /\ generation = Cardinality(listed) + Cardinality(hidden)
NeverDenied == ~(~auth /\ result = "Denied" /\ listed # {})
NeverStale == ~(result = "Stale")
NeverRetired == ~(result = "Retired" /\ hidden = {"A1"} /\ "B1" \in listed)
============================================================================
