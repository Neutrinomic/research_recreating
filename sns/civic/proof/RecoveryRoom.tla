---------------------------- MODULE RecoveryRoom ----------------------------
EXTENDS Naturals
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES swap, initial, free, state
vars == <<swap, initial, free, state>>
Floor == IF swap THEN 60002 ELSE 40000
Threshold == IF Fault = "Uniform" THEN 60002 ELSE IF Fault = "Leak" THEN 40000 ELSE Floor
Init ==
    /\ swap \in BOOLEAN /\ initial \in {40000,40001,50000,60002,60003,80000}
    /\ free = initial /\ state = "Blocked"
Retry ==
    LET allow == free > Threshold \/ (free = Threshold /\ Fault = "Boundary")
    IN /\ state = "Blocked" /\ UNCHANGED <<swap,initial>>
       /\ state' = IF allow THEN "Retried" ELSE "Held"
       /\ free' = IF allow THEN free-1 ELSE free
Receipt ==
    /\ state # "Paid" /\ state' = "Paid"
    /\ free' = IF Fault = "Double" THEN free-1 ELSE free
    /\ UNCHANGED <<swap,initial>>
Next == Retry \/ Receipt \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
RetryRoomSafe ==
    /\ (state = "Held" => initial <= Floor)
    /\ (state = "Retried" => free >= Floor /\ initial = free+1)
    /\ (initial <= Floor => free = initial)
NeverResend == ~(~swap /\ initial = 40001 /\ state = "Retried")
NeverReserved == ~(~swap /\ initial = 40000 /\ state = "Held")
NeverSwap == ~(swap /\ initial = 60002 /\ state = "Held")
NeverSwapRoom == ~(swap /\ initial = 60003 /\ state = "Retried")
NeverFinal == ~(swap /\ initial = 40000 /\ state = "Paid")
=============================================================================
