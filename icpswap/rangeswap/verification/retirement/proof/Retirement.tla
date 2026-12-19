--------------------------- MODULE Retirement ---------------------------
EXTENDS Naturals, ICRules
CONSTANT IgnoreVersion, ClearOnEmpty, UseCurrentPool
VARIABLES retired, reused, legs, physical, version, first, mixed, late, cleared, origin
vars == <<retired, reused, legs, physical, version, first, mixed, late, cleared, origin>>
Assets == {1, 2}
Init ==
    /\ retired = FALSE /\ reused = FALSE
    /\ legs = <<"Available", "Available">> /\ physical = <<0, 0>>
    /\ version = 0 /\ first = 0 /\ mixed = FALSE
    /\ late = FALSE /\ cleared = FALSE /\ origin = 0

Retire ==
    /\ ~retired /\ retired' = TRUE /\ version' = 1
    /\ UNCHANGED <<reused, legs, physical, first, mixed, late, cleared, origin>>
Reuse ==
    /\ retired /\ ~reused /\ reused' = TRUE
    /\ UNCHANGED <<retired, legs, physical, version, first, mixed, late, cleared, origin>>
Late ==
    /\ retired /\ ~late /\ late' = TRUE
    /\ UNCHANGED <<retired, reused, legs, physical, version, first, mixed, cleared, origin>>

\* Only the original canister holds the saved request and staging account.
\* A committed turn changes local history. A lost paid reply leaves a hold.
Move(i, from, to, effect) ==
    /\ retired /\ legs[i] = from
    /\ legs' = [legs EXCEPT ![i] = to]
    /\ physical' = [physical EXCEPT ![i] = @ + effect]
    /\ version' = version + 1
    /\ UNCHANGED <<retired, reused, first, mixed, late, cleared, origin>>
Exit(i) == Move(i, "Available", "Reserved", 0)
Pay(i) == Move(i, "Reserved", "Paid", 1)
Loss(i) == Move(i, "Reserved", "Unknown", 1)
Refuse(i) == Move(i, "Reserved", "Released", 0)
Prove(i) == Move(i, "Unknown", "Paid", 0)

\* The first page carries its local Rechain revision. Reads never move value.
PageOne ==
    /\ retired /\ first = 0 /\ first' = version
    /\ UNCHANGED <<retired, reused, legs, physical, version, mixed, late, cleared, origin>>
PageTwo ==
    /\ first > 0 /\ (IgnoreVersion \/ first = version)
    /\ mixed' = (first # version)
    /\ UNCHANGED <<retired, reused, legs, physical, version, first, late, cleared, origin>>
Inspect ==
    /\ retired /\ late
    /\ origin' = IF UseCurrentPool /\ reused THEN 2 ELSE 1
    /\ UNCHANGED <<retired, reused, legs, physical, version, first, mixed, late, cleared>>
\* A zero local balance cannot establish the absence of late transfers.
Clear ==
    /\ ClearOnEmpty /\ retired /\ legs = <<"Paid", "Paid">> /\ cleared' = TRUE
    /\ UNCHANGED <<retired, reused, legs, physical, version, first, mixed, late, origin>>
Next == Retire \/ Reuse \/ Late \/ PageOne \/ PageTwo \/ Inspect \/ Clear
        \/ (\E i \in Assets : Exit(i) \/ Pay(i) \/ Loss(i) \/ Refuse(i) \/ Prove(i))
        \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

SafeRetirement ==
    /\ ~mixed /\ ~cleared /\ origin \in {0, 1}
    /\ \A i \in Assets :
        physical[i] = (IF legs[i] \in {"Paid", "Unknown"} THEN 1 ELSE 0)
NeverInterrupted == ~(legs = <<"Paid", "Unknown">> /\ reused)
NeverBoth == ~(legs = <<"Paid", "Paid">> /\ version = 7)
NeverReleased == ~(legs = <<"Paid", "Released">>)
NeverStale == ~(first > 0 /\ first # version /\ legs[1] = "Paid")
NeverLate == ~(reused /\ late /\ origin = 1 /\ legs = <<"Paid", "Paid">>)
========================================================================
