----------------------------- MODULE Journal -----------------------------
EXTENDS Integers
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLE s

\* Last 14 entries, two payment slots, two possible asset freezes, one
\* resting order and up to one armed maker. Reduce 64 pages to two per send.
Pages == 2
Orders == 1
Assets == 2
Row(phase) == [status |-> phase, attempt |-> IF phase = 2 THEN 1 ELSE 0, page |-> 0]
Init ==
    \E peer \in {1,2}, armed \in 0..1 :
        s = [left |-> 14, orders |-> Orders, freezes |-> Assets,
             armed |-> armed, lastExpiry |-> FALSE,
             t |-> <<Row(1), Row(peer)>>, direct |-> peer = 1]

Pending(x) == x.status \in {2,3}
Reply == IF Fault = "reply" THEN 0 ELSE 1
Scan(x) == IF Pending(x) /\ x.page < Pages THEN Pages - x.page ELSE 0
Charge(x) == (IF x.status \in 1..3 THEN 1 ELSE 0)
             + (IF x.status = 2 THEN Reply ELSE 0) + Scan(x)
Floor == Orders + Assets + Charge(s.t[1]) + Charge(s.t[2])
         + (IF Fault = "lease" THEN 0 ELSE s.armed)
Can(op,x) ==
    /\ s.left > 0
    /\ CASE op = 23 -> x.side = 0
         [] Fault = "legacy" -> op \in {6,17,19,21} \/ s.left > 3
         [] op = 4 -> s.left >= Floor + Pages + 4
         [] op = 5 -> s.left >= Floor + 1 + Reply + (IF x.status = 1 THEN Pages ELSE 0)
         [] op = 20 -> x.page < Pages \/ s.left > Floor \/ Fault = "unbounded"
         [] OTHER -> TRUE
Write(op,i,next) ==
    /\ Can(op,IF op = 23 THEN [side |-> 0] ELSE s.t[i])
    /\ s' = IC!Commit(s,[next EXCEPT !.left = @ - 1],TRUE,TRUE)
PerSlot(i) ==
    LET x == s.t[i]
        push == i = 2 /\ s.direct
        finish == [s EXCEPT !.t[i] = Row(4)]
    IN \/ /\ ~push /\ x.status = 4
          /\ Write(4,i,[s EXCEPT !.t[i] = Row(1)])
       \/ /\ ~push /\ x.status \in {1,3} /\ x.attempt < 2 /\ x.page = 0
          /\ Write(5,i,[s EXCEPT !.t[i].status = 2, !.t[i].attempt = @ + 1])
       \/ /\ x.status = 1 /\ Write(IF push THEN 17 ELSE 15,i,finish)
       \/ /\ x.status = 2
          /\ \E op \in {7,8}, freeze \in 0..1 :
             /\ freeze <= s.freezes
             /\ LET result == IF op = 7 /\ x.attempt = 1 THEN finish
                               ELSE [s EXCEPT !.t[i].status = 3]
                IN Write(op,i,[result EXCEPT !.freezes = @ - freeze])
       \/ /\ Pending(x)
          /\ \/ Write(20,i,[s EXCEPT !.t[i].page = @ + 1])
             \/ \E op \in {6,21} : Write(op,i,finish)
Next ==
    \/ \E i \in 1..2 : PerSlot(i)
    \/ /\ s.orders > 0
       /\ \E op \in {11,26} : Write(op,1,[s EXCEPT !.orders = @ - 1])
    \* Charge the order and lease separately, even if one sweep can close both.
    \/ /\ s.armed > 0
       /\ \/ Write(23,1,[s EXCEPT !.armed = @ - 1])
          \/ Write(24,1,[s EXCEPT !.armed = @ - 1, !.lastExpiry = (s.left = 1)])
    \/ /\ s.freezes > 0 /\ Write(19,1,[s EXCEPT !.freezes = @ - 1])
    \/ UNCHANGED s

\* Independent worst-case drain. A late reply may arrive after any page.
\* The terminal decision includes the final data page.
Owed(x) ==
    CASE x.status = 1 -> 1
      [] x.status = 2 -> IF x.page = 0 THEN 4 ELSE IF x.page = 1 THEN 3 ELSE 2
      [] x.status = 3 -> IF x.page = 0 THEN 3 ELSE IF x.page = 1 THEN 2 ELSE 1
      [] OTHER -> 0
JournalSafety ==
    /\ s.left >= s.orders + s.freezes + s.armed + Owed(s.t[1]) + Owed(s.t[2])
    /\ \A i \in 1..2 :
        LET x == s.t[i] IN
        /\ (x.status = 1 => Can(IF i = 2 /\ s.direct THEN 17 ELSE 15,x))
        /\ (x.status = 2 => Can(7,x) /\ Can(8,x))
        /\ (Pending(x) => Can(6,x) /\ Can(21,x) /\ (x.page < 2 => Can(20,x)))
    /\ (s.orders > 0 => Can(11,s.t[1]) /\ Can(26,s.t[1]))
    /\ ~Can(23,[side |-> 1])
    /\ (s.armed > 0 => Can(23,[side |-> 0]) /\ Can(24,s.t[1]))
    /\ (s.freezes > 0 => Can(19,s.t[1]))
NeverDrained == ~(s.left = 0 /\ s.t[1].status = 4 /\ s.t[2].status = 4)
NeverRetry == ~(s.t[1].attempt = 2 /\ s.t[1].status = 3 /\ s.t[1].page = 2)
NeverExtra == ~(s.t[1].page > 2)
NeverLastLease == ~(s.lastExpiry /\ s.armed = 0 /\ s.left = 0
                    /\ s.t[1].status = 4 /\ s.t[2].status = 4)
=============================================================================
