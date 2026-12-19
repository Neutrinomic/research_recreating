--------------------------- MODULE Replacement ----------------------------
EXTENDS Naturals, ICRules
CONSTANT Fault
VARIABLES old, fresh, published, retained
vars == <<old, fresh, published, retained>>
Init == /\ old = "Active" /\ fresh = "Idle" /\ published = 1 /\ retained = FALSE
Retiring == /\ old = "Active" /\ old' = "Retiring"
            /\ UNCHANGED <<fresh, published, retained>>
Retired == /\ old = "Retiring" /\ old' = "Retired" /\ retained' = TRUE
           /\ UNCHANGED <<fresh, published>>
Reserve ==
    /\ fresh = "Idle" /\ (old = "Retired" \/ Fault = "early")
    /\ fresh' = "Reserved" /\ UNCHANGED <<old, published, retained>>
Finish ==
    /\ fresh = "Reserved" /\ fresh' = "Active"
    /\ published' = IF Fault = "shadow" THEN 1 ELSE 2
    /\ UNCHANGED <<old, retained>>
Late ==
    /\ retained /\ fresh = "Active"
    /\ UNCHANGED vars
Next == Retiring \/ Retired \/ Reserve \/ Finish \/ Late \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
UniqueLive == /\ (fresh # "Idle" => old = "Retired" /\ retained)
              /\ (fresh = "Active" => published = 2)
NeverReused == ~(fresh = "Active" /\ retained /\ published = 2)
NeverWaiting == old # "Retiring"
============================================================================
