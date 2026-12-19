------------------------------ MODULE MandateRoom ------------------------------
EXTENDS Integers
IC == INSTANCE ICRules
CONSTANT Protect
VARIABLES cost, phase, written, held, edit, exit, event
vars == <<cost,phase,written,held,edit,exit,event>>

\* Proposed Council accounting only. Leave five slots for one member's
\* exit. Replace each 10,080-record publication + poll by a grouped step.
Ordinary == 2050000
Pressure == Ordinary + 5
Poll == 10080
Need(c) == IF Protect THEN c ELSE 0

Init ==
    /\ cost \in {1,2}
    /\ written \in {Ordinary-Poll, Ordinary-Poll-1, Ordinary-Poll-2, Ordinary-Poll-3}
    /\ held = 0 /\ phase = "New" /\ edit = 0 /\ exit = 0 /\ event = "Init"

Log(next,count,delta,limit,label) ==
    LET fits == written + count + held + delta <= limit
    IN /\ phase' = IC!Commit(phase,next,TRUE,fits)
       /\ written' = IC!Commit(written,written+count,TRUE,fits)
       /\ held' = IC!Commit(held,held+delta,TRUE,fits)
       /\ event' = IF fits THEN label ELSE IF phase = "New" THEN "Refused" ELSE "Stranded"

Decision ==
    /\ UNCHANGED <<cost,edit,exit>>
    /\ \/ /\ phase = "New"
          /\ Log("Voting",1,Poll-1+Need(cost),Ordinary,"Admitted")
       \/ /\ phase = "Voting"
          /\ Log("Delay",Poll-1,1-Poll,Pressure,"Adopted")
       \/ /\ phase = "Voting"
          /\ Log("Rejected",Poll-1,1-Poll-Need(cost),Pressure,"Rejected")
       \/ /\ phase = "Delay" /\ phase' = "Ready" /\ event' = "Timelock"
          /\ UNCHANGED <<written,held>>
       \/ /\ phase = "Ready"
          /\ Log(IF cost=1 THEN "Done" ELSE "Dispatched",1,cost-1-Need(cost),
                 IF Protect THEN Pressure ELSE Ordinary,"Started")
       \/ /\ phase = "Ready" /\ Protect
          /\ Log("Expired",1,-cost,Pressure,"Expired")
       \/ /\ phase = "Dispatched"
          /\ Log("Done",1,-1,Pressure,"Receipt")

Other ==
    /\ UNCHANGED <<phase,held,cost>>
    /\ \/ /\ edit=0 /\ written+held < Ordinary
          /\ written'=written+1 /\ edit'=1 /\ UNCHANGED exit /\ event'="Edit"
       \/ /\ exit=0 /\ written+held+5 <= Pressure
          /\ written'=written+5 /\ exit'=1 /\ UNCHANGED edit /\ event'="Exit"
Next == Decision \/ Other \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
MandateRoomSafe ==
    /\ event # "Stranded"
    /\ written + held <= Ordinary + 5*exit /\ held>=0
    /\ held = CASE phase = "Voting" -> Poll-1+Need(cost)
                  [] phase \in {"Delay","Ready"} -> Need(cost)
                  [] phase = "Dispatched" -> 1
                  [] OTHER -> 0
NeverFee == ~(phase="Done" /\ cost=1 /\ exit=1 /\ written=Pressure)
NeverExternal == ~(phase="Done" /\ cost=2 /\ exit=1 /\ written=Pressure)
NeverExpire == ~(phase="Expired" /\ exit=1)
NeverRefuse == event # "Refused"
NeverRejected == phase # "Rejected"
=============================================================================
