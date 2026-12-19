--------------------------- MODULE ModeBoundary ---------------------------
EXTENDS Naturals, ICRules
CONSTANT Fault
VARIABLES pc, op, initial, now, owner, sent, mode, old
vars == <<pc, op, initial, now, owner, sent, mode, old>>
Roles == {"Governor","Controller","Admin","Validator","Other"}
Privileged(role) == role \in {"Governor","Controller"}
Modes == 0..2
Orders == 3
Current(role) == Privileged(role) \/ (role = "Admin" /\ op = Orders)
Historical(role) == Current(role) \/ (role = "Admin" /\ op \in {0,1})
Init ==
    /\ pc = "Request" /\ op \in (Modes \cup {Orders}) /\ initial \in Roles
    /\ now = initial /\ owner = "None" /\ sent = FALSE /\ mode = 2 /\ old = FALSE
\* The append-only reducer understands past grants. Reprojection has no
\* live dispatch and does not consult the current caller or role.
Replay ==
    /\ pc = "Request" /\ Historical(initial)
    /\ pc' = "Replayed" /\ old' = TRUE /\ owner' = initial
    /\ UNCHANGED <<op,initial,now,sent,mode>>
Admit ==
    /\ pc = "Request"
    /\ LET allowed == IF Fault = "Admission" THEN Historical(initial) ELSE Current(initial)
       IN /\ pc' = IF allowed THEN "Waiting" ELSE "Rejected"
          /\ owner' = IF allowed THEN initial ELSE "None"
    /\ UNCHANGED <<op,initial,now,sent,mode,old>>
\* Controller membership can change during an await even if no local
\* revision changed. A caller could still hold an older admin assignment.
Race == /\ pc = "Waiting" /\ now' \in (IF initial = "Governor" THEN {initial} ELSE Roles \ {"Governor"})
        /\ UNCHANGED <<pc,op,initial,owner,sent,mode,old>>
Issue ==
    /\ pc = "Waiting"
    /\ LET permitted == IF Fault = "Dispatch" THEN Historical(now) ELSE Current(now)
       IN \E ok \in BOOLEAN :
          /\ sent' = Dispatched(permitted,0,ok,TRUE)
          /\ pc' = IF sent' THEN "Sent" ELSE "Skipped"
          /\ mode' = IF sent' /\ op \in Modes THEN op ELSE mode
    /\ UNCHANGED <<op,initial,now,owner,old>>
Next == Admit \/ Replay \/ Race \/ Issue \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
RestrictedMode ==
    /\ (~old /\ owner # "None" => Current(initial))
    /\ (sent => ~old /\ Current(now))
    /\ (mode # 2 => sent /\ Privileged(initial) /\ Privileged(now))
    /\ (old => pc = "Replayed" /\ owner = initial /\ ~sent)
NeverGovernance == ~(sent /\ mode = 0 /\ initial = "Governor" /\ now = initial)
NeverController == ~(sent /\ mode = 1 /\ initial = "Controller" /\ now = initial)
NeverDropped == ~(pc = "Skipped" /\ op = 0 /\ initial = "Controller" /\ now = "Admin")
NeverAdminRejected == ~(pc = "Rejected" /\ op = 0 /\ initial = "Admin")
NeverAdminOrders == ~(sent /\ op = Orders /\ initial = "Admin" /\ now = initial)
NeverOldMode == ~(old /\ initial = "Admin" /\ op = 0)
===========================================================================
