----------------------------- MODULE OwnerQueue -----------------------------
EXTENDS Naturals
CONSTANT Bug
VARIABLES a, b, access, incoming, held, read
vars == <<a,b,access,incoming,held,read>>
Pending(s) == s \in {1,2,3,7,8}
NextStates(s) ==
    CASE s=1 -> {2,7}
      [] s=2 -> {3,4,5,7,8}
      [] s=3 -> {4,8}
      [] s=7 -> {1,5}
      [] OTHER -> {}
Gross(s,n) == IF Pending(s) THEN n ELSE 0
Queue(s,n) ==
    IF (Bug="timeout" /\ s=3) \/ (Bug="policy" /\ ~access)
        \/ (Bug="hold" /\ s=7) \/ (Bug="dispute" /\ s=8)
    THEN 0
    ELSE IF Bug="dust" /\ s=6 THEN 1 ELSE Gross(s,n)
Init ==
    /\ read=FALSE /\ a=1 /\ b \in {1,6} /\ access=TRUE /\ incoming=TRUE
    /\ held = <<10,Gross(b,7)>>
LegA ==
    /\ a' \in NextStates(a)
    /\ held' = <<IF a' \in {4,5} THEN 0 ELSE held[1],held[2]>>
    /\ UNCHANGED <<b,access,incoming>>
LegB ==
    /\ b' \in NextStates(b)
    /\ held' = <<held[1],IF b' \in {4,5} THEN 0 ELSE held[2]>>
    /\ UNCHANGED <<a,access,incoming>>
Transition == LegA \/ LegB
    \/ (access'= ~access /\ UNCHANGED <<a,b,incoming,held>>)
    \/ (incoming'=FALSE /\ UNCHANGED <<a,b,access,held>>)
Next == (Transition /\ UNCHANGED read)
    \/ (~read /\ read'=TRUE /\ UNCHANGED <<a,b,access,incoming,held>>)
    \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
QueueSound == read =>
    /\ held[1] = Queue(a,10) + (IF Bug="input" /\ incoming THEN 11 ELSE 0)
    /\ held[2] = (IF Bug="linked" /\ a=4 THEN 0 ELSE Queue(b,7))
NeverHeld == ~(a=7 /\ b=4 /\ ~access)
NeverSplit == ~(a=4 /\ b=3)
NeverDust == ~(a=3 /\ b=6 /\ ~incoming)
NeverDispute == ~(a=8 /\ b=4)
NeverPaid == ~(a=4 /\ b=4 /\ ~incoming)
NeverReturned == ~(a=5 /\ b=4)
=============================================================================
