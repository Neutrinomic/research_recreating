--------------------------- MODULE TicketRoom ---------------------------
EXTENDS Naturals, ICRules
CONSTANT Fault
VARIABLES spare, active, sold, phase, age, outcome, wrong
vars == <<spare,active,sold,phase,age,outcome,wrong>>
\* spare excludes the existing credit, settlement, close and first-refund
\* allowance. Each first buyer uses exactly its prebudgeted five records.
Init == /\ spare=8 /\ active=0 /\ sold=0 /\ phase="Open" /\ age=FALSE /\ wrong=FALSE /\ outcome=""
New ==
  /\ phase="Open"
  /\ LET ok == active<2 /\ spare>=3
         create == ok \/ (Fault="Over" /\ spare>=2) \/ (Fault="Limit" /\ active=2)
     IN /\ active'=IF create THEN active+1 ELSE active
        /\ spare'=IF create THEN spare-(IF Fault="NoHold" THEN 1 ELSE 2) ELSE spare
        /\ wrong'=(ok# create \/ (ok /\ spare' # spare-2))
        /\ outcome'=IF ok THEN "New" ELSE "Refuse"
  /\ UNCHANGED <<sold,phase,age>>
Age == /\ age=FALSE /\ age'=TRUE /\ UNCHANGED <<spare,active,sold,phase,outcome,wrong>>
Close == /\ phase="Open" /\ phase'=IF sold=2 THEN "Commit" ELSE "Abort"
         /\ UNCHANGED <<spare,active,sold,age,outcome,wrong>>
Confirm(first,use) ==
  /\ phase="Open" /\ (IF first THEN sold<2 ELSE sold>0)
  /\ (IF use THEN active>0 ELSE (first \/ spare>0))
  /\ LET need == IF first THEN 0 ELSE 1
         release == IF use THEN 1 ELSE 0
     IN /\ sold'=IF first THEN sold+1 ELSE sold
        /\ active'=active-release
        /\ spare'=IF Fault="Debit" /\ use THEN spare-1 ELSE (spare+release)-need
        /\ wrong'=(spare'+need # spare+release)
        /\ outcome'=IF first THEN "First" ELSE IF use THEN "Ticket" ELSE "Extra"
  /\ UNCHANGED <<phase,age>>
Clear(purge) ==
  /\ active>0
  /\ LET open == phase="Open"
         allowed == ~purge \/ ~open \/ (age /\ active=2)
         clear == allowed \/ (Fault="Early" /\ purge)
         n == IF ~clear THEN 0 ELSE IF purge THEN active ELSE 1
     IN /\ active'=active-n
        /\ spare'=IF n=0 THEN spare ELSE spare+n-(IF Fault="Leak" THEN 0 ELSE 1)
        /\ sold'=IF Fault="Lose" THEN 0 ELSE sold
        /\ wrong'=(clear#allowed \/ sold'#sold \/ (n>0 /\ spare'+1#spare+n))
        /\ outcome'=IF n=0 THEN "Young" ELSE IF ~purge THEN "Cancel" ELSE IF open THEN "Old" ELSE "Closed"
  /\ UNCHANGED <<phase,age>>
Finish ==
  /\ phase \in {"Commit","Abort"}
  /\ phase'="Done" /\ outcome'=IF phase="Abort" THEN "Refund" ELSE "Settle"
  /\ wrong'=(Fault="Block" /\ active>0)
  /\ UNCHANGED <<spare,active,sold,age>>
Next == New \/ Age \/ Close \/ Finish \/ (\E x,y \in BOOLEAN: Confirm(x,y))
     \/ (\E p \in BOOLEAN: Clear(p)) \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
TicketRoomSafe == ~wrong /\ spare \in 0..8 /\ sold \in 0..2 /\ active \in 0..2
NeverPressure == ~(outcome="Refuse" /\ spare<3)
NeverYoung == outcome#"Young"
NeverOld == outcome#"Old"
NeverAfter == ~(outcome="Closed" /\ phase="Done")
NeverRefund == ~(outcome="Refund" /\ sold=1 /\ active>0)
NeverPaid == ~(outcome="Settle" /\ active>0)
NeverRefresh == ~(outcome="Ticket" /\ spare=0)
NeverOrdinary == ~(outcome="First" /\ spare=0)
NeverCancel == ~(outcome="Cancel" /\ spare=0)
=============================================================================
