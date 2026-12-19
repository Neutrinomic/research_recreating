--------------------------- MODULE TicketRace ---------------------------
EXTENDS Naturals, ICRules
CONSTANT Fault
VARIABLES prior, id, ticket, room, read, credit, phase, mark, bad
vars == <<prior,id,ticket,room,read,credit,phase,mark,bad>>
Min(a,b) == IF a < b THEN a ELSE b
Init == /\ prior \in {0,2} /\ id = 0 /\ ticket = 0 /\ room = 3
        /\ read = <<>> /\ credit = 0 /\ phase = "Open" /\ mark = "" /\ bad=FALSE
Active == phase = "Open" /\ credit = 0
New(n,auth) ==
  /\ Active /\ id < 2
  /\ LET range == n > 0 /\ prior+n \in 2..6 /\ prior+room >= 2
         allowed == range /\ auth /\ ticket = 0
         create == allowed \/ (Fault="Replace" /\ ticket>0 /\ n=1)
                     \/ (Fault="Limits" /\ ~range) \/ (Fault="Auth" /\ ~auth)
         amount == IF Fault="Request" THEN n ELSE Min(n,room)
     IN /\ id' = IF create THEN id+1 ELSE id
        /\ ticket' = IF create THEN amount ELSE ticket
        /\ bad' = (create # allowed \/ (create /\ amount # Min(n,room)))
        /\ mark' = IF ~create THEN "Denied" ELSE IF n>room THEN "Clip" ELSE "New"
  /\ UNCHANGED <<prior,room,read,credit,phase>>
Cancel(owner,selected) ==
  /\ Active /\ ticket>0
  /\ LET allowed == owner /\ selected=id
         drop == allowed \/ (Fault="Foreign" /\ ~owner) \/ (Fault="Cancel" /\ selected#id)
     IN /\ ticket' = IF drop THEN 0 ELSE ticket
        /\ mark' = IF drop THEN "Cancel" ELSE IF owner THEN "Old" ELSE "Other"
        /\ bad' = (drop # allowed)
  /\ UNCHANGED <<prior,id,room,read,credit,phase>>
Inspect(n,pin) ==
  /\ Active /\ read= <<>> /\ (~pin \/ ticket>0)
  /\ read'= <<n,IF pin THEN id ELSE 0,ticket>>
  /\ UNCHANGED <<prior,id,ticket,room,credit,phase,mark,bad>>
Compete == /\ Active /\ room=3 /\ room'=1
           /\ UNCHANGED <<prior,id,ticket,read,credit,phase,mark,bad>>
Close == /\ phase="Open" /\ phase'="Closed"
         /\ UNCHANGED <<prior,id,ticket,read,credit,room,mark,bad>>
Deliver(commit) ==
  /\ read# <<>>
  /\ LET d == IF read[1] > prior THEN read[1]-prior ELSE 0
         actual == Min(room, Min(6-prior,d))
         valid == read[2]=0 \/ (ticket>0 /\ read[2]=id)
         eligible == actual>0 /\ actual+prior>=2
         good == Active /\ valid /\ eligible /\ d>=ticket
         required == IF Fault="Old" THEN read[3] ELSE ticket
         offered == CASE Fault="Total" -> read[1] [] Fault="Clipped" -> actual [] OTHER -> d
         approve == (Active \/ Fault="Closed") /\ (valid \/ Fault="Pin")
                 /\ (eligible \/ Fault="Minimum") /\ offered>=required
         change == IF Fault="Excess" THEN d ELSE actual
     IN /\ credit'=Commit(credit,change,commit,approve)
        /\ ticket'=IF (approve /\ (commit \/ Fault="Trap")) \/ Fault="Remove" THEN 0 ELSE ticket
        /\ bad'=(credit' # (IF good /\ commit THEN actual ELSE 0)
                   \/ ticket' # (IF good /\ commit THEN 0 ELSE ticket))
        /\ mark'=CASE phase="Closed" -> "Late"
                   [] ~commit -> "Trap"
                   [] ~valid -> "Stale"
                   [] ticket>read[3] /\ d<ticket -> "Changed"
                   [] d<ticket -> "Short"
                   [] ~eligible -> "Small"
                   [] ticket=0 -> "Free"
                   [] actual<ticket -> "Partial"
                   [] d>ticket -> "Above"
                   [] OTHER -> "Exact"
  /\ read'= <<>> /\ UNCHANGED <<prior,id,room,phase>>
Next == (\E n \in {0,1,2,3,4,7}, a \in BOOLEAN: New(n,a))
     \/ (\E a \in BOOLEAN,i \in 1..2: Cancel(a,i))
     \/ (\E b \in {1,2,3,4,5,8}, p \in BOOLEAN: Inspect(b,p))
     \/ Compete \/ Close \/ (\E c \in BOOLEAN: Deliver(c)) \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
TicketRaceSafe == ~bad /\ credit<=room /\ prior+credit<=6 /\ (credit=0 \/ ticket=0)
NeverNew == ~(mark="New" /\ prior=0)
NeverDeny == mark#"Denied"
NeverClip == mark#"Clip"
NeverOwner == mark#"Cancel"
NeverWrong == mark#"Other"
NeverOld == mark#"Old"
NeverStale == ~(mark="Stale" /\ ticket>0 /\ id=2)
NeverChanged == mark#"Changed"
NeverShort == ~(mark="Short" /\ prior=2 /\ ticket=3)
NeverRace == ~(mark="Partial" /\ prior=2 /\ credit=1)
NeverTrap == ~(mark="Trap" /\ ticket>0)
NeverLate == ~(mark="Late" /\ ticket>0)
NeverFirst == ~(mark="Exact" /\ prior=0)
NeverAbove == ~(mark="Above" /\ prior=2)
NeverFree == ~(mark="Free" /\ credit>0)
=============================================================================
