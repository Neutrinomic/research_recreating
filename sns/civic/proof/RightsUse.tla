----------------------------- MODULE RightsUse -----------------------------
EXTENDS Naturals, ICRules
CONSTANT Fault
VARIABLES right, rev, live, phase, fixed, credits, event, wrong
vars == <<right,rev,live,phase,fixed,credits,event,wrong>>
\* Operation indices include a second vote action (follow) and a second
\* configure action (auto stake). Manager powers only allow editing.
Need == <<1,3,4,5,6,7,8,9,4,1>>
Init == /\ right \in 1..10 /\ rev=1 /\ live=TRUE /\ phase="Ready"
        /\ fixed="None" /\ credits=0 /\ event="Start" /\ wrong=FALSE
Change == /\ rev<3 /\ rev'=rev+1 /\ live'=~live
          /\ event'="Edit" /\ UNCHANGED <<right,phase,fixed,credits,wrong>>
Send(op,same,seen,newRoll) ==
  /\ phase="Ready" /\ seen<=rev
  /\ LET fresh == newRoll \/ op#3
         allowed == Need[op]=right /\ same /\ seen=rev /\ fresh /\ live
         accept == (Need[op]=right \/ Fault="Wrong") /\ (same \/ Fault="Seat")
                   /\ (seen=rev \/ Fault="Epoch") /\ (live \/ Fault="Old")
                   /\ (fresh \/ Fault="Cutoff")
         money == op \in {4,5,6,7}
     IN /\ phase'=IF accept THEN (IF money THEN "Held" ELSE "Applied") ELSE "Refused"
        /\ event'=IF accept THEN "Sent" ELSE "Refuse"
        /\ fixed'=IF accept /\ money THEN "Approved" ELSE "None"
        /\ wrong'= ((allowed#accept) \/ (accept /\ Fault="Owner"))
  /\ UNCHANGED <<right,rev,live,credits>>
Finish == /\ phase="Held" \/ (Fault="Replay" /\ phase="Done")
          /\ fixed'=IF Fault="Redirect" THEN "Changed" ELSE fixed
          /\ phase'="Done" /\ event'="Finish"
          /\ credits'=IF ~live /\ Fault="Drop" THEN credits ELSE credits+1
          /\ UNCHANGED <<right,rev,live,wrong>>
Next == Change \/ Finish \/ (\E i \in 1..10,s,f \in BOOLEAN,r \in 1..3: Send(i,s,r,f)) \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
RightsUseSafe == ~wrong /\ (phase="Done" => fixed="Approved" /\ credits=1)
NeverDeny == phase#"Refused"
NeverFresh == ~(phase="Applied" /\ rev=3 /\ event="Sent")
NeverHold == phase#"Held"
NeverRevoked == ~(phase="Done" /\ ~live /\ event="Finish")
NeverNew == ~(phase="Done" /\ rev=3)
NeverSubmit == ~(phase="Applied" /\ right=3)
NeverVote == ~(phase="Applied" /\ right=4)
=============================================================================
