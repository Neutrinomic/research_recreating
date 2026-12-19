--------------------------- MODULE IssuanceLinks ---------------------------
EXTENDS Naturals, FiniteSets
CONSTANT Fault
\* Project a V1 snapshot onto one issuance and two later references
\* that already passed the owner and ticket checks. Missing slots and
\* creation receipts reporting an existing pool or refusal consume nothing.
VARIABLES pass, children, checked, admit
vars == <<pass, children, checked, admit>>
States == {"ready", "held", "spent", "returned"}
Kinds == {"none", "exists", "refused", "pending", "created", "refunded"}
Init == /\ pass \in States /\ children \in [1..2 -> Kinds]
        /\ checked = FALSE /\ admit = FALSE
Reason(k) == CASE k = "pending" -> "held"
               [] k = "created" -> "spent"
               [] k = "refunded" -> "returned"
               [] OTHER -> "ready"
Uses == {i \in 1..2 : Reason(children[i]) # "ready"}
Convert ==
    /\ ~checked /\ checked' = TRUE
    /\ admit' = (/\ \A i \in Uses : Reason(children[i]) = pass
                 /\ (Fault = "missing" \/ pass = "ready" \/ Uses # {})
                 /\ (Fault = "duplicate" \/ Cardinality(Uses) <= 1))
    /\ UNCHANGED <<pass, children>>
Spec == Init /\ [][Convert \/ UNCHANGED vars]_vars

\* An independent exact count for each kind of disposition also requires
\* that a valid pass with only historical attempts remains usable.
Count(k) == Cardinality({i \in 1..2 : children[i] = k})
Proper == /\ Count("pending") = (IF pass = "held" THEN 1 ELSE 0)
          /\ Count("created") = (IF pass = "spent" THEN 1 ELSE 0)
          /\ Count("refunded") = (IF pass = "returned" THEN 1 ELSE 0)
LinkedIssuance == checked => (admit = Proper)
NeverReady == ~(admit /\ children = <<"refused", "exists">>)
NeverHeld == ~(admit /\ children = <<"exists", "pending">>)
NeverSpent == ~(admit /\ children = <<"refused", "created">>)
NeverReturned == ~(admit /\ children = <<"exists", "refunded">>)
NeverOrphan == ~(checked /\ ~admit /\ pass = "spent" /\ children = <<"refused", "none">>)
NeverDuplicate == ~(checked /\ ~admit /\ pass = "returned" /\ children = <<"refunded", "refunded">>)
=============================================================================
