----------------------------- MODULE Metadata ---------------------------------
EXTENDS Naturals, FiniteSets
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES fields, state, last
vars == <<fields,state,last>>
Ids == {1,2}
\* Both submissions reviewed revision zero. The first can change two fields.
\* The second either competes for the first field or changes the third.
Keys == {"Name","URL","Logo"}
Init ==
   /\ fields \in {<<{"Name","URL"},{"Name"}>>,
                     <<{"Name","URL"},{"Logo"}>>}
   /\ state = [version |-> 0, owner |-> [f \in Keys |-> 0],
          status |-> [i \in Ids |-> "New"], held |-> {}, records |-> 0]
   /\ last = "Start"
New(i) == state.status[i]="New"
Fresh(i) == \A f \in fields[i]: state.owner[f]=0
Admission(i,mode) ==
   /\ New(i)
   /\ LET why == IF ~Fresh(i) THEN "Stale" ELSE mode
          admit == why="Good" \/ why=Fault
      IN /\ state'=IF admit THEN [state EXCEPT !.held=@ \cup {i}, !.status[i]="Open"] ELSE state
         /\ last'=IF admit /\ why#"Good" THEN "Invalid" ELSE why
Resolve(i,mode) ==
   /\ state.status[i]="Open"
   /\ LET adopted == mode="Pass" \/ mode=Fault
          bad == adopted /\ mode#"Pass"
      IN /\ last'=IF bad THEN "Invalid" ELSE mode
         /\ state'=[state EXCEPT !.status[i]=IF adopted THEN "Ready" ELSE "Rejected",
                     !.held=IF adopted \/ Fault="Leak" THEN @ ELSE @ \ {i}]
Apply(i,mode) ==
   /\ state.status[i] \in {"Ready","Done"}
   /\ LET why == CASE state.status[i]="Done" -> "Replay"
                    [] mode="Late" -> "Late"
                    [] ~Fresh(i) -> "Conflict"
                    [] OTHER -> mode
          valid == why="OnTime"
          run == (valid /\ Fault#"Block") \/ Fault=why \/ why="Trap"
          after == [state EXCEPT !.version=@+1, !.status[i]="Done",
                    !.owner=[f \in Keys |-> IF (f \in fields[i] \/ Fault="Extra") /\
                                               ~(Fault="Drop" /\ f="URL")
                                           THEN i ELSE state.owner[f]],
                    !.held=@ \ {i}, !.records=IF Fault="Omit" THEN @ ELSE @+1]
          expire == [state EXCEPT !.status[i]="Expired", !.held=@ \ {i}]
          committed == IC!Commit(state,after,TRUE,why#"Trap" \/ Fault="Trap")
      IN /\ state'=IF run THEN committed ELSE IF why="Late" THEN expire ELSE state
         /\ last'=IF (valid /\ ~run) \/ (run /\ ~valid /\ why#"Trap") \/ (why="Trap" /\ state'#state)
                    THEN "Invalid" ELSE why
Next ==
  /\ UNCHANGED fields
  /\ \/ \E i \in Ids:
          \/ \E k \in {"Owner","Empty","Malformed","Budget","Good"}: Admission(i,k)
          \/ \E k \in {"Rejected","OneOwner","Signer","Blind","Pass"}: Resolve(i,k)
          \/ \E k \in {"OnTime","Early","Late","Trap","Mismatch"}: Apply(i,k)
     \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
Done == {i \in Ids: state.status[i]="Done"}
MetadataSafe ==
   /\ last#"Invalid"
   /\ state.version=Cardinality(Done) /\ state.records=state.version
   /\ state.held={i \in Ids: state.status[i] \in {"Ready","Open"}}
   /\ \A f \in Keys:
          LET written == {i \in Done: f \in fields[i]}
          IN IF written={} THEN state.owner[f]=0 ELSE written={state.owner[f]}
NeverBoth == Cardinality(Done)#2
NeverReverse == ~(last="OnTime" /\ Done={2} /\ state.status[1]="Ready")
NeverPartial == ~(Done={1} /\ state.owner["Logo"]=0)
NeverContest == last#"Conflict"
NeverStale == last#"Stale"
NeverReject == last#"Rejected"
NeverHeld == ~(last="Early" /\ state.held=Ids)
NeverTrap == last#"Trap"
NeverExpired == ~(last="Late" /\ state.held={})
NeverReplay == last#"Replay"
NeverOwner == last#"Owner"
NeverBlind == last#"Blind"
NeverBudget == last#"Budget"
=============================================================================
