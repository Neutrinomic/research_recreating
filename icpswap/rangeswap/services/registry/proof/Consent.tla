------------------------------ MODULE Consent -------------------------------
EXTENDS Naturals, ICRules
CONSTANT Fault
VARIABLES caller, method, exact, valid, current, ready, shown, done,
          displayed, sender, allowance, sends, credit, ticket
vars == <<caller, method, exact, valid, current, ready, shown, done, displayed,
          sender, allowance, sends, credit, ticket>>
Private == {"create", "return", "recover"}
Public == {"fund", "issue"}
Init ==
    /\ caller \in {"owner", "other", "cold"}
    /\ method \in Private \cup Public \cup {"admin"}
    /\ exact \in BOOLEAN /\ valid \in BOOLEAN /\ ready \in BOOLEAN
    /\ current \in {3,5}
    /\ shown = FALSE /\ done = FALSE /\ displayed = 0 /\ sender = "none"
    /\ allowance = 10 /\ sends = 0 /\ credit = 8 /\ ticket = 3
\* Public terms carry price or fee 3 in the signed bytes. A private
\* ticket or pending receipt retained 3 even when policy changed to 5.
CanShow ==
    /\ exact /\ valid
    /\ ((method \in Public /\ current = 3)
        \/ (method \in Private /\ caller = "owner" /\ ready))
Display ==
    /\ ~done /\ valid /\ (exact \/ Fault = "projection")
    /\ ((method \in Public /\ current = 3)
        \/ (method \in Private /\ (caller = "owner" \/ Fault = "leak") /\ ready))
    /\ shown' = TRUE /\ done' = TRUE /\ sender' = caller
    /\ displayed' = IF Fault = "rewrite" THEN current ELSE ticket
    /\ sends' = IF Fault = "dispatch" THEN 1 ELSE 0
    /\ UNCHANGED <<caller, method, exact, valid, current, ready, allowance, credit, ticket>>
Decline ==
    /\ ~done /\ ~CanShow /\ done' = TRUE
    /\ UNCHANGED <<caller, method, exact, valid, current, ready, shown, displayed,
                     sender, allowance, sends, credit, ticket>>
Next == Display \/ Decline \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
BoundConsent ==
    /\ allowance = 10 /\ credit = 8 /\ ticket = 3 /\ sends = 0
    /\ (done => (shown = CanShow))
    /\ (shown => sender = caller /\ displayed = 3)
    /\ (~shown => sender = "none" /\ displayed = 0)
NeverCold == ~(shown /\ caller = "cold" /\ method = "fund")
NeverIssue == ~(shown /\ method = "issue")
NeverCreate == ~(shown /\ method = "create" /\ current = 5)
NeverReturn == ~(shown /\ method = "return" /\ current = 5)
NeverRecover == ~(shown /\ method = "recover" /\ current = 5)
NeverPrivateRefusal == ~(done /\ ~shown /\ method = "create" /\ caller = "other" /\ ready /\ valid /\ exact)
NeverExpiredPrice == ~(done /\ ~shown /\ method = "issue" /\ current = 5 /\ valid /\ exact)
============================================================================
