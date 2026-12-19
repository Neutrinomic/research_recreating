------------------------------ MODULE Reader ------------------------------
EXTENDS Naturals, Sequences
CONSTANT Bug
VARIABLES pc, data, cursor, seen, account, pageOwner, final, checked
vars == <<pc,data,cursor,seen,account,pageOwner,final,checked>>
Init ==
  /\ pc="Read" /\ cursor=0 /\ seen= <<>> /\ checked=FALSE
  /\ data \in {<<1,0,1>>, <<0,0,1>>, <<0,0,0>>, <<1,1,1>>}
  /\ account=1 /\ pageOwner=1 /\ final= <<>>
Keys(v) == SelectSeq(<<1,2,3>>,LAMBDA k: v[k]=1)
Page ==
  /\ pc="Read" /\ cursor<3
  /\ LET key == cursor+1 IN
      /\ cursor'=key
      /\ seen'=IF data[key]=1 THEN Append(seen,key) ELSE seen
      /\ pageOwner' \in {1,2}
      /\ pc'=IF pageOwner'#1 /\ Bug#"Owner" THEN "Discard"
             ELSE IF key=3 \/ (Bug="Stop" /\ data[key]=0) THEN "Check" ELSE "Read"
  /\ UNCHANGED <<data,account,final,checked>>
Check ==
  /\ pc="Check"
  /\ account' \in {1,2}
  /\ checked'= (Bug#"Skip")
  /\ final' \in {Keys(data),<<>>,<<2>>,<<3,1>>}
  /\ pc'=IF (account'=1 \/ Bug="Switch") /\ (seen=final' \/ Bug="Stale")
           THEN "Publish" ELSE "Discard"
  /\ UNCHANGED <<data,cursor,seen,pageOwner>>
Next == Page \/ Check \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
Guarded ==
  /\ (pc#"Discard" => pageOwner=1)
  /\ (pc="Publish" => account=1 /\ checked /\ cursor=3 /\ seen=final)
NeverEmpty == ~(pc="Publish" /\ data= <<0,0,1>> /\ seen= <<3>>)
NeverNone == ~(pc="Publish" /\ seen= <<>>)
NeverStale == ~(pc="Discard" /\ checked /\ account=1 /\ final#seen)
NeverOwner == ~(pc="Discard" /\ pageOwner=2)
NeverSwitch == ~(pc="Discard" /\ account=2)
=============================================================================
