--------------------------- MODULE Governance ----------------------------
EXTENDS Naturals, ICRules
CONSTANT Fault
VARIABLES phase, authoritative, approved, exact, version, member,
          current, issued, safe, first
vars == <<phase, authoritative, approved, exact, version, member,
          current, issued, safe, first>>
Init ==
    /\ phase = "Validated" /\ authoritative = TRUE /\ approved = TRUE /\ exact = TRUE
    /\ version = 1 /\ member = TRUE /\ current = 1 /\ issued = {}
    /\ safe = TRUE /\ first = FALSE

\* Input shape, membership, and both management observations passed
\* preliminary validation. Authority can change again before either send.
Race ==
    /\ phase = "Validated"
    /\ authoritative' \in BOOLEAN /\ approved' \in BOOLEAN
    /\ exact' \in BOOLEAN /\ version' \in {1,2} /\ member' \in BOOLEAN
    /\ UNCHANGED <<phase, current, issued, safe, first>>
Valid == authoritative /\ approved /\ exact /\ version = 1 /\ member
Dispatch ==
    /\ phase = "Validated"
    /\ LET allowed == (authoritative \/ Fault = "authority")
                      /\ approved /\ exact /\ (version = 1 \/ Fault = "version") /\ member
       IN \E ok \in BOOLEAN :
          /\ phase' = IF Dispatched(allowed, 0, ok, TRUE) THEN "Sent" ELSE "Skipped"
          /\ issued' = IF phase' = "Sent" THEN issued \cup {current} ELSE issued
          /\ safe' = (safe /\ (phase' # "Sent" \/ (Valid /\ current \notin issued)))
    /\ UNCHANGED <<authoritative, approved, exact, version, member, current, first>>
Reply ==
    /\ phase = "Sent"
    /\ phase' \in {"Done","Lost","Rejected"}
    /\ UNCHANGED <<authoritative, approved, exact, version, member, current, issued, safe, first>>
Another ==
    /\ phase = "Done" /\ current = 1
    /\ first' = TRUE /\ current' = 2 /\ phase' = "Validated"
    /\ UNCHANGED <<authoritative, approved, exact, version, member, issued, safe>>
Next == Race \/ Dispatch \/ Reply \/ Another \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
GuardedBatch == safe /\ (current = 2 => first /\ 1 \in issued)
NeverCompleted == ~(current = 2 /\ phase = "Done")
NeverRevoked == ~(first /\ ~authoritative /\ phase = "Skipped")
NeverVersionDrift == ~(first /\ version = 2 /\ phase = "Skipped")
NeverUnknown == ~(first /\ phase = "Lost")
===========================================================================
