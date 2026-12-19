--------------------------- MODULE InstallGate ----------------------------
EXTENDS Naturals, ICRules
CONSTANT SkipRecheck
VARIABLES selected, approved, auth, observed, sent, verdict
vars == <<selected, approved, auth, observed, sent, verdict>>
Idle == [id |-> 0, hash |-> 0, pair |-> FALSE]
Init ==
    /\ selected = 1 /\ approved = 1 /\ auth = TRUE
    /\ observed = Idle /\ sent = Idle /\ verdict = "Waiting"
Observe ==
    /\ verdict = "Waiting"
    /\ \E digest \in {1, 2}, exact \in BOOLEAN :
        observed' = [id |-> selected, hash |-> digest, pair |-> exact]
    /\ verdict' = "Checked"
    /\ UNCHANGED <<selected, approved, auth, sent>>
Race ==
    /\ verdict = "Checked"
    /\ selected' \in {1, 2} /\ approved' \in {1, 2} /\ auth' \in BOOLEAN
    /\ UNCHANGED <<observed, sent, verdict>>
Decide ==
    /\ verdict = "Checked"
    /\ LET allowed == auth /\ observed.pair /\ observed.hash = approved
                   /\ (SkipRecheck \/ observed.id = selected)
       IN \E ok \in BOOLEAN :
          /\ sent' = IF Dispatched(allowed, 0, ok, TRUE) THEN observed ELSE Idle
          /\ verdict' = IF sent' = Idle THEN "Denied" ELSE "Sent"
    /\ UNCHANGED <<selected, approved, auth, observed>>
Next == Observe \/ Race \/ Decide \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
SafeInstallGate == verdict = "Sent" =>
    /\ sent.id = selected /\ sent.hash = approved /\ sent.pair /\ auth
NeverAdmitted == verdict # "Sent"
NeverRevoked == ~(verdict = "Denied" /\ ~auth)
NeverStale == ~(verdict = "Denied" /\ observed.id # selected /\ auth /\ observed.pair /\ observed.hash = approved)
NeverWrongControllers == ~(verdict = "Denied" /\ ~observed.pair /\ auth)
NeverWrongHash == ~(verdict = "Denied" /\ observed.hash # approved /\ auth)
===========================================================================
