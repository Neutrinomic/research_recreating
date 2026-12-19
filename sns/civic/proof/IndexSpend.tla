-------------------------- MODULE IndexSpend -------------------------------
EXTENDS Naturals, ICRules
CONSTANT Fault
VARIABLES bound, service, kind, pending, state, bad
vars == <<bound,service,kind,pending,state,bad>>
Init == /\ bound \in BOOLEAN /\ service \in BOOLEAN
        /\ kind \in {"Grant","Stake","Maturity"}
        /\ pending=FALSE /\ state="Ready" /\ bad=FALSE
Request(sub,agent,up) ==
  /\ state="Ready" /\ (kind#"Grant" \/ ~sub)
  /\ LET protected == bound /\ service
         policy == ~protected \/ Fault=kind \/ (sub /\ Fault="Sub") \/ (agent /\ Fault="Delegate")
         dispatch == ~protected \/ Fault="Funds"
         admit == policy /\ (up \/ Fault#"Lost")
     IN /\ bad'=((admit=protected) \/ (dispatch=protected))
        /\ pending'=admit /\ state'=CASE ~admit -> "Refused"
                                   [] ~bound /\ service -> "Legacy"
                                   [] ~up -> "Down"
                                   [] agent -> "Delegated"
                                   [] OTHER -> "Booked"
  /\ UNCHANGED <<bound,service,kind>>
Recover(verified,listed) ==
  /\ pending
  /\ LET paid == verified /\ (Fault#"Legacy" \/ ~service)
         send == Fault="Retry" /\ verified /\ ~listed
     IN /\ bad'=((verified#paid) \/ send)
        /\ pending'=~paid
        /\ state'=CASE paid /\ ~listed -> "PaidDuringLag"
                      [] paid -> "Paid"
                      [] listed -> "Wait"
                      [] OTHER -> "Unknown"
  /\ UNCHANGED <<bound,service,kind>>
Next == (\E s,a,u \in BOOLEAN: Request(s,a,u)) \/ (\E v,l \in BOOLEAN: Recover(v,l)) \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
IndexSpendSafe == ~bad /\ ~(pending /\ bound /\ service)
NeverBlock == state#"Refused"
NeverLegacy == state#"Legacy"
NeverDown == state#"Down"
NeverDelegated == state#"Delegated"
NeverLag == state#"PaidDuringLag"
NeverHold == state#"Wait"
NeverNormal == state#"Paid"
=============================================================================
