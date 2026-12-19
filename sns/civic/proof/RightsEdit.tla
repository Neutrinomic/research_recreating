---------------------------- MODULE RightsEdit ----------------------------
EXTENDS Naturals, FiniteSets, ICRules
CONSTANT Fault
VARIABLES old, full, blocked, next, linked, event, bad
vars == <<old,full,blocked,next,linked,event,bad>>
Votes == {3,4,10}
Grants == {{x}: x \in 1..10} \cup {{3,4},{3,5},{2,4,10}}
Init == /\ old \in {{},{3},{3,4},{2,4,10}}
        /\ full \in BOOLEAN /\ blocked \in BOOLEAN
        /\ next=old /\ linked=(old#{}) /\ event="Init" /\ bad=FALSE
Edit(who,req,add,selfTarget,current) ==
  /\ event="Init"
  /\ LET manager == who \in {"Owner","Full"}
         voting == who="Voting" /\ req \subseteq Votes
         room == ~full \/ old#{}
         admissible == IF add THEN room /\ ~blocked ELSE req \subseteq old
         ok == ~selfTarget /\ current /\ (manager \/ voting) /\ admissible
         allowed == manager \/ voting
                    \/ (Fault="Manager" /\ who="Motion")
                    \/ (Fault="Voting" /\ who="Voting")
                    \/ (Fault="Mixed" /\ who="Voting" /\ req \cap Votes#{})
         doEdit == (current \/ Fault="Stale") /\ (Fault="Owner" \/ ~selfTarget)
                   /\ allowed /\ (IF add THEN (room \/ Fault="Overfull") /\ (~blocked \/ Fault="Busy")
                                  ELSE (req \subseteq old \/ (Fault="Partial" /\ req \cap old#{})))
         correct == IF ~ok THEN old ELSE IF add THEN old \cup req ELSE old \ req
         applied == IF ~doEdit THEN old ELSE IF add THEN
                         (IF Fault="Union" THEN req ELSE old \cup req) ELSE old \ req
     IN /\ next'=applied
        /\ linked'=IF Fault="Index" THEN linked ELSE applied#{}
        /\ bad'= (ok# doEdit \/ correct#applied)
        /\ event'=CASE ~doEdit -> "Refuse"
                      [] ~add /\ blocked -> "Revoke"
                      [] ~add -> "Remove"
                      [] full -> "Existing"
                      [] who="Voting" -> "Vote"
                      [] who="Full" -> "Full"
                      [] OTHER -> "Add"
  /\ UNCHANGED <<old,full,blocked>>
Next == (\E w \in {"Owner","Full","Voting","Motion","None"},r \in Grants,a,o,c \in BOOLEAN:
          Edit(w,r,a,o,c)) \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
RightsEditSafe == ~bad /\ linked=(next#{})
NeverOwner == event#"Add"
NeverManage == event#"Full"
NeverVote == event#"Vote"
NeverRefuse == event#"Refuse"
NeverExisting == event#"Existing"
NeverRemove == ~(event="Remove" /\ ~linked)
NeverRevoke == event#"Revoke"
=============================================================================
