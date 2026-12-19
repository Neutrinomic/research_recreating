----------------------------- MODULE Views -----------------------------
EXTENDS Naturals, Sequences
CONSTANT Fault
VARIABLES state, again
vars == <<state, again>>
Ids == 1..3
Owner(i) == IF i = 2 THEN "Bob" ELSE "Ada"
Order(i) == IF i = 1 /\ again THEN 4 ELSE i
Closed == {"Filled", "Canceled"}
Resting(i) == state[i] = "Rest" \/ (Fault = 1 /\ state[i] = "Selected")
Read(i, user) == Owner(i) = user \/ Fault = 2
Exits(user) == {Order(i) : i \in {j \in Ids : state[j] \in Closed /\ Read(j,user)}}
\* The first order can fail and be replaced by order 4 on the same position.
Failure(i) == state[i] = "Failed" \/ (Fault = 3 /\ i = 1 /\ again)
Newer(i,j) == IF Fault = 4 /\ again THEN Order(i) < Order(j) ELSE Order(i) > Order(j)
Recent == IF Newer(1,3) THEN <<1,3>> ELSE <<3,1>>
OnlyAda(i) == Read(i,"Ada") /\ Resting(i)
Mine == SelectSeq(Recent, OnlyAda)
Init == /\ state = [i \in Ids |-> "Rest"] /\ again = FALSE
Move(i, a, b) == /\ state[i] = a /\ state' = [state EXCEPT ![i] = b]
                 /\ UNCHANGED again
Replace == /\ state[1] = "Failed" /\ again = FALSE
           /\ state' = [state EXCEPT ![1] = "Rest"] /\ again' = TRUE
Next == Replace
     \/ (\E i \in Ids :
            Move(i, "Rest", "Selected") \/ Move(i, "Selected", "Pending")
         \/ Move(i, "Pending", "Rest") \/ Move(i, "Pending", "Failed")
         \/ Move(i, "Pending", "Filled") \/ Move(i, "Rest", "Canceled"))
     \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
VisibleOrders ==
    /\ \A i \in Ids :
         /\ (Resting(i) <=> state[i] = "Rest")
         /\ (Failure(i) => state[i] = "Failed")
         /\ \A user \in {"Ada","Bob","guest"} :
              (Order(i) \in Exits(user) <=> (Owner(i) = user /\ state[i] \in Closed))
    /\ (Len(Mine) = 2 => Order(Mine[1]) > Order(Mine[2]))
NeverMixed == ~(state[1] = "Selected" /\ state[2] = "Filled" /\ state[3] = "Rest")
NeverPrivate == ~(Exits("Ada") = {1,3} /\ Exits("Bob") = {2} /\ Exits("guest") = {})
NeverReplaced == ~(again /\ Mine = <<1,3>>)
NeverFailed == ~(state[1] = "Failed" /\ state[2] = "Canceled")
=========================================================================
