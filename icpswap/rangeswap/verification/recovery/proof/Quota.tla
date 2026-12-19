------------------------------ MODULE Quota ------------------------------
EXTENDS Naturals
CONSTANT SplitMethods
VARIABLES time, start, read, sweep, denied, rolled
vars == <<time, start, read, sweep, denied, rolled>>

\* One principal in seconds, two method classes. Calls to reconcile an
\* unknown transfer also charge the read class. A rejected intercanister
\* call still consumes quota at admission. Time is monotone.
Init ==
    /\ time = 0 /\ start = 0 /\ read = 0 /\ sweep = 0
    /\ denied = FALSE /\ rolled = FALSE

Charge(balance) ==
    LET expired == time >= start + 60
        reads == IF expired THEN 0 ELSE read
        sends == IF expired THEN 0 ELSE sweep
        n == IF SplitMethods THEN (IF balance THEN reads ELSE sends) ELSE reads+sends
    IN /\ start' = IF expired THEN time ELSE start
       /\ read' = IF n<10 /\ balance THEN reads + 1 ELSE reads
       /\ sweep' = IF n<10 /\ ~balance THEN sends + 1 ELSE sends
       /\ denied' = (n >= 10)
       /\ rolled' = (rolled \/ (expired /\ read+sweep=10))
       /\ UNCHANGED time

Later == /\ time \in {0,59}
         /\ time' = IF time = 0 THEN 59 ELSE 60
         /\ UNCHANGED <<start,read,sweep,denied,rolled>>
Next == Charge(TRUE) \/ Charge(FALSE) \/ Later
Spec == Init /\ [][Next]_vars
SharedQuota == /\ read+sweep <= 10
               /\ (denied => read+sweep=10)
               /\ (start # 0 => time>=60)
NeverLimited == ~(time=59 /\ read=9 /\ sweep=1 /\ denied)
NeverReset == ~(time=60 /\ rolled /\ start=60 /\ sweep=1 /\ read=0 /\ ~denied)
==========================================================================
