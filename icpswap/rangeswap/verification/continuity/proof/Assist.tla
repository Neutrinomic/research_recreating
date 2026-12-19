--------------------------- MODULE Assist ---------------------------
EXTENDS Naturals
CONSTANT Bug
VARIABLES who, valid, authority, pending, paid, blocked, sent, claimed
v == <<who,valid,authority,pending,paid,blocked,sent,claimed>>
Init ==
    /\ who \in {"Owner","Other","Controller"} /\ valid \in BOOLEAN
    /\ authority=TRUE /\ pending=TRUE /\ paid=0 /\ blocked=FALSE
    /\ sent=1 /\ claimed=FALSE
Begin == /\ ~blocked /\ ~claimed
         /\ (who="Owner" \/ (who="Controller" /\ authority) \/ Bug="Scope")
         /\ blocked'=TRUE /\ UNCHANGED <<who,valid,authority,pending,paid,sent,claimed>>
Revoke == /\ ~claimed /\ authority /\ authority'=FALSE /\ UNCHANGED <<who,valid,pending,paid,blocked,sent,claimed>>
Race == /\ pending /\ pending'=FALSE /\ paid'=1
        /\ UNCHANGED <<who,valid,authority,blocked,sent,claimed>>
Receipt ==
   /\ blocked /\ ~claimed
   /\ (pending \/ Bug="Late") /\ (valid \/ Bug="Absent")
   /\ (who # "Controller" \/ authority \/ Bug="Revoked")
   /\ claimed'=TRUE /\ pending'=FALSE /\ paid'=paid+1
   /\ sent'=IF Bug="Resend" THEN 2 ELSE sent
   /\ UNCHANGED <<who,valid,authority,blocked>>
Next == Begin \/ Revoke \/ Race \/ Receipt \/ UNCHANGED v
Spec == Init /\ [][Next]_v
OneEffect ==
   /\ paid<=1 /\ sent=1 /\ (pending=(paid=0))
   /\ (claimed => (valid /\ who # "Other"))
   /\ (claimed /\ who="Controller" => authority)
NeverOwner == ~(claimed /\ who="Owner")
NeverAssisted == ~(claimed /\ who="Controller")
NeverNoProof == ~(pending /\ blocked /\ ~valid)
NeverRaced == ~(blocked /\ ~pending /\ ~claimed)
=============================================================================
