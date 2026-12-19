---------------------------- MODULE Observation -----------------------------
EXTENDS Naturals, ICRules
CONSTANT Fault
VARIABLES sent, applied, offset, identical, issuer, fresh, current, previous, resolved,
          pinned, observed
vars == <<sent, applied, offset, identical, issuer, fresh, current, previous, resolved,
          pinned, observed>>
\* Four independently reviewed images share a vocabulary. Even
\* these cannot substitute for one another under an active creation.
Reviewed == {1, 2, 3, 4}
Images == Reviewed \cup {5}
Init ==
    /\ sent = 1 /\ applied = FALSE /\ offset = 0 /\ identical = FALSE
    /\ issuer = FALSE /\ fresh = TRUE /\ current = 0 /\ previous = 0 /\ resolved = FALSE
    /\ pinned \in Images /\ observed = 0
\* The first record predates the held command. A later exact registry
\* event on this creation can only come from the single locked sender.
Observe ==
    /\ ~resolved /\ offset = 0
    /\ offset' \in {1,2} /\ identical' \in BOOLEAN /\ issuer' \in BOOLEAN
    /\ fresh' \in BOOLEAN /\ observed' \in Images
    /\ applied' = (offset'=2 /\ identical' /\ issuer')
    /\ current' = IF applied' THEN 1 ELSE current
    /\ UNCHANGED <<sent,previous,resolved,pinned>>
Override ==
    /\ offset > 0 /\ ~resolved /\ current' = 2
    /\ UNCHANGED <<sent, applied, offset, identical, issuer, fresh, previous, resolved,
                    pinned, observed>>
Resolve ==
    /\ ~resolved /\ fresh /\ identical /\ issuer
    /\ (pinned \in Reviewed \/ Fault = "unknown")
    /\ (observed = pinned \/ (Fault = "swap" /\ observed \in Reviewed))
    /\ (offset = 2 \/ (Fault = "old" /\ offset = 1))
    /\ resolved' = TRUE /\ previous' = current
    /\ current' = IF Fault = "resend" THEN 1 ELSE current
    /\ sent' = IF Fault = "resend" THEN sent+1 ELSE sent
    /\ UNCHANGED <<applied, offset, identical, issuer, fresh, pinned, observed>>
Next == Observe \/ Override \/ Resolve \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
ExactObservation == /\ sent = 1
                    /\ (resolved => applied /\ current = previous /\ pinned \in Reviewed
                                    /\ observed = pinned /\ fresh)
NeverLater == ~(resolved /\ current = 2)
NeverOld == ~(~resolved /\ offset = 1 /\ identical /\ issuer)
NeverRevoked == ~(~resolved /\ applied /\ ~fresh)
NeverOriginal == ~(resolved /\ pinned = 1)
NeverCandidate == ~(resolved /\ pinned = 2)
NeverCandidate9 == ~(resolved /\ pinned = 3)
NeverSuccessor == ~(resolved /\ pinned = 4)
NeverMismatch == ~(~resolved /\ applied /\ fresh /\ pinned = 1 /\ observed = 2)
============================================================================
