--------------------------- MODULE OrderInventory ---------------------------
EXTENDS Naturals, Sequences
CONSTANT Fault
VARIABLES changed, when, level, s
vars == <<changed,when,level,s>>

\* Four siblings share each range. Position and order are distinct keys.
\* Owner 1 also has an unlocked sibling. The first pair of each tie is
\* deliberately placed in the same time unit.
Ids == 1..8
Owner(i) == IF i \in {4,5,6} THEN 2 ELSE 1
Upper == <<2,3,4,1>>
Lower == <<5,8,7,6>>
Time(i) == <<1,2,2,3,4,5,5,6>>[i]
Limit(i) == <<8,7,7,7,3,2,2,2>>[i]
BeforeOrAfter == {"Missing","Duplicate","Sibling","WrongId","WrongSide","Input",
    "SwapLimit","SwapTime","SwapId","WrongOwner","Newest","Unlinked","Mixed",
    "Executing","Selected","HiddenWorker","Orphan","Gap","WrongEvent","Terminal","StopEmpty","Loop",
    "AlreadyConverted","WrongPlacement","Replacement"}
OnlyAfter == {"Bystander","NewMatch","Interior","Repriced"}
Init ==
    /\ changed \in BeforeOrAfter \cup OnlyAfter \cup {"None"}
    /\ when \in IF changed \in BeforeOrAfter THEN {13,14} ELSE {14}
    /\ level \in IF changed="None" THEN {5,7} ELSE {5}
    /\ s = [pc |-> "Book", build |-> 13, user |-> 1, cursor |-> 0, found |-> 0,
            empty |-> FALSE, old |-> FALSE, snapshot |-> <<>>, bad |-> FALSE]
Advance(x) == s'=x /\ UNCHANGED <<changed,when,level>>
Reject == Advance([s EXCEPT !.pc="Rejected"])
Issue == IF when=s.build THEN changed ELSE "None"
P(i) ==
    [position |-> 10+i, order |-> 100+i, owner |-> Owner(i),
     state |-> CASE i=2 /\ Issue="Unlinked" -> "Free"
               [] i=3 /\ Issue="HiddenWorker" -> "Executing" [] OTHER -> "Resting",
     up |-> i<=4, lower |-> IF i<=4 THEN 6 ELSE 1,
     upper |-> IF i<=4 THEN 9 ELSE 4,
     limit |-> IF i=1 /\ Issue="Repriced" THEN 9 ELSE Limit(i),
     placed |-> Time(i), amount |-> 50+i]
\* The public row records the single-sided amount at the placement edge.
\* Reconstructing that amount from liquidity uses the AMM outside this model.
Row(p) ==
    [position |-> p.position, order |-> p.order, up |-> p.up,
     lower |-> p.lower, upper |-> p.upper, limit |-> p.limit, placed |-> p.placed,
     input0 |-> IF p.up THEN p.amount ELSE 0, input1 |-> IF p.up THEN 0 ELSE p.amount]
Rows(ids) == [k \in DOMAIN ids |-> Row(P(ids[k]))]
PublicUpper ==
    CASE Issue="Missing" -> Rows(<<3,4,1>>)
      [] Issue="Duplicate" -> Rows(<<2,2,3,4,1>>)
      [] Issue="Sibling" -> <<[Row(P(2)) EXCEPT !.position=19]>> \o Rows(<<3,4,1>>)
      [] Issue="WrongId" -> <<[Row(P(2)) EXCEPT !.order=101]>> \o Rows(<<3,4,1>>)
      [] Issue="WrongSide" -> <<[Row(P(2)) EXCEPT !.up=FALSE]>> \o Rows(<<3,4,1>>)
      [] Issue="Input" -> <<[Row(P(2)) EXCEPT !.input1=1]>> \o Rows(<<3,4,1>>)
      [] Issue="SwapLimit" -> Rows(<<1,2,3,4>>)
      [] Issue="SwapId" -> Rows(<<3,2,4,1>>)
      [] OTHER -> Rows(Upper)
PublicLower == IF Issue="SwapTime" THEN Rows(<<5,7,8,6>>) ELSE Rows(Lower)
Combined == PublicUpper \o PublicLower
Joins ==
    /\ Len(Combined)=8
    /\ \A i \in Ids :
         /\ P(i).state="Resting"
         /\ IF P(i).up THEN P(i).lower < P(i).limit /\ P(i).limit <= P(i).upper
                        ELSE P(i).lower <= P(i).limit /\ P(i).limit < P(i).upper
         /\ \E k \in DOMAIN Combined : Combined[k]=Row(P(i))
    /\ \A k \in DOMAIN Combined :
         /\ Combined[k].up=(k<=Len(PublicUpper))
         /\ \A j \in 1..(k-1) : Combined[j].order # Combined[k].order
                              /\ Combined[j].position # Combined[k].position
Less(a,b) ==
    \/ a.limit < b.limit
    \/ a.limit=b.limit /\ a.placed < b.placed
    \/ a.limit=b.limit /\ a.placed=b.placed /\ a.order < b.order
Sorted(rows,up) ==
    \A k \in 2..Len(rows) : IF up THEN Less(rows[k-1],rows[k])
                                  ELSE Less(rows[k],rows[k-1])
Mine(ids,u) == SelectSeq(ids,LAMBDA i : P(i).owner=u)
ByOwner(u) ==
    LET top == IF u=1 THEN <<2,3,1>> ELSE <<4>>
        bottom == IF u=1 THEN <<8,7>> ELSE <<5,6>>
        emitted == IF Issue="WrongOwner" /\ u=1 THEN <<2,4,1>> ELSE top
    IN Rows(emitted)=Rows(Mine(Upper,u)) /\ Rows(bottom)=Rows(Mine(Lower,u))
ByTime(u) ==
    LET emitted == IF u=1 THEN (IF Issue="Newest" THEN <<8,7,2,3,1>> ELSE <<8,7,3,2,1>>)
                           ELSE <<6,5,4>>
        rows == Rows(emitted)
    IN /\ {emitted[i] : i \in DOMAIN emitted} = {i \in Ids : P(i).owner=u}
       /\ \A k \in 2..Len(rows) :
             \/ rows[k-1].placed > rows[k].placed
             \/ rows[k-1].placed=rows[k].placed /\ rows[k-1].order > rows[k].order
Idle ==
    LET stack == IF Issue \in {"Mixed","Selected"} THEN <<12>> ELSE <<>>
        pending == IF Issue \in {"Mixed","Executing"} THEN 15 ELSE 0
    IN stack = <<>> /\ pending=0
Tick == CASE Issue="NewMatch" -> 9 [] Issue="AlreadyConverted" -> 0
          [] Issue="Interior" -> 7 [] OTHER -> level
Matches == {i \in Ids : IF P(i).up THEN Tick>=P(i).upper ELSE Tick<P(i).lower}
Sibling == [position |-> 19, owner |-> 1, lower |-> 6, upper |-> 9,
            liquidity |-> IF Issue="Bystander" THEN 17 ELSE 16]
Snapshot == <<[i \in Ids |-> P(i)],Sibling,Tick,Matches>>
\* Link placements to this owner's request stream independently of which
\* page emits them. A repeated order must never replace a missing sibling.
Stream(u) == CASE u=1 -> <<0,0,99,0,1,2,3,7,8>>
               [] Issue="Orphan" -> <<0,0,98,4,5,5>>
               [] OTHER -> <<0,0,98,4,5,6>>
PlacementTick(i) == IF Issue="WrongPlacement" /\ i=1 THEN 6 ELSE 5
Covered(u) ==
    LET r == SelectSeq(Stream(u),LAMBDA i : i \in Ids)
    IN /\ {r[j] : j \in DOMAIN r} = {i \in Ids : P(i).owner=u}
       /\ \A j \in 2..Len(r) : P(r[j-1]).order < P(r[j]).order
       /\ \A i \in {j \in Ids : P(j).owner=u} :
             IF P(i).up THEN PlacementTick(i) < P(i).lower ELSE PlacementTick(i) > P(i).upper
Ready ==
    /\ Joins \/ Fault="Join"
    /\ (Sorted(PublicUpper,TRUE) /\ Sorted(PublicLower,FALSE)) \/ Fault="Order"
    /\ (\A u \in {1,2} : ByOwner(u)) \/ Fault="Owner"
    /\ (\A u \in {1,2} : ByTime(u)) \/ Fault="Newest"
    /\ Idle \/ Fault="Worker"
    /\ Matches={} \/ Fault="Converted"
    /\ (\A u \in {1,2} : Covered(u)) \/ Fault="Placement"
    /\ s.build=13 \/ Snapshot=s.snapshot \/ Fault="Drift"
Inspect ==
    /\ s.pc="Book"
    /\ IF Ready THEN Advance([s EXCEPT !.pc="History"]) ELSE Reject

\* History visits two physical owner requests per page. Zero denotes a
\* nonplacement request. 99 is an earlier placement with its own closed
\* position and terminal receipt. 98 is an older replaced order on position
\* 14 with neither current state nor a terminal receipt.
Requests == Stream(s.user)
End == IF s.cursor+2 < Len(Requests) THEN s.cursor+2 ELSE Len(Requests)
NextCursor == IF End=Len(Requests) THEN 0 ELSE End
Event(k) ==
    LET i == Requests[k]
    IN CASE i=99 -> <<k,80,99,7,"Canceled",4,TRUE>>
         [] i=98 -> <<k,14,98,8,"Absent",0,FALSE>>
         [] OTHER -> <<k,P(i).position,P(i).order,P(i).limit,"Resting",0,FALSE>>
Page ==
    LET indices == IF s.cursor+1=End THEN <<End>> ELSE <<s.cursor+1,End>>
        placed == SelectSeq(indices,LAMBDA k : Requests[k] # 0)
    IN [k \in DOMAIN placed |-> Event(placed[k])]
Returned ==
    CASE Issue="Gap" /\ s.user=2 /\ s.cursor=4 -> <<>>
      [] Issue="WrongEvent" /\ s.user=1 /\ s.cursor=4 -> <<Event(5),[Event(6) EXCEPT ![2]=19]>>
      [] Issue="Terminal" /\ s.user=1 /\ s.cursor=2 -> <<[Event(3) EXCEPT ![6]=0]>>
      [] Issue="Replacement" /\ s.user=2 /\ s.cursor=2 ->
            <<[Event(3) EXCEPT ![5]="Resting"],Event(4)>>
      [] OTHER -> Page
Cursor ==
    CASE Issue="StopEmpty" /\ s.cursor=0 -> 0
      [] Issue="Loop" /\ s.cursor=2 -> 2
      [] OTHER -> NextCursor
ReadPage ==
    /\ s.pc="History"
    /\ IF (Page=Returned \/ Fault="History") /\ (Cursor=NextCursor \/ Fault="Cursor")
       THEN Advance([s EXCEPT !.cursor=Cursor, !.found=@+Len(Returned),
                      !.bad=(Cursor # NextCursor \/ Page # Returned),
                      !.empty=(@ \/ (Returned = <<>> /\ Cursor # 0)),
                      !.old=(@ \/ (s.user=1 /\ s.cursor=2)),
                      !.user=IF Cursor=0 THEN 2 ELSE s.user,
                      !.pc=IF Cursor=0 /\ s.user=2 THEN "Complete" ELSE "History"])
       ELSE Reject
Keep ==
    /\ s.pc="Complete" /\ s.build=13
    /\ Advance([s EXCEPT !.snapshot=Snapshot, !.pc="Book", !.build=14,
                !.cursor=0, !.user=1, !.found=0, !.old=FALSE, !.empty=FALSE])
Next == Inspect \/ ReadPage \/ Keep \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
SameInventory ==
    /\ ~s.bad
    /\ (s.pc="Complete" => Issue="None" /\ s.found=10 /\ s.empty /\ s.old)
    /\ (s.pc="Complete" /\ s.build=14 => Snapshot=s.snapshot /\ changed="None")
    /\ (s.pc="Rejected" => Issue # "None")
NeverRestored == ~(s.pc="Complete" /\ s.build=14)
NeverPartial == ~(s.pc="Complete" /\ s.build=14 /\ Tick=7 /\ Matches={})
NeverConverted == ~(s.pc="Rejected" /\ s.build=13 /\ Issue="AlreadyConverted")
NeverReplacement == ~(s.pc="Rejected" /\ Issue="Replacement")
NeverEmpty == ~(s.pc="History" /\ s.empty /\ s.cursor=2 /\ s.found=0)
NeverOlder == ~(s.pc="History" /\ s.old /\ s.found=1)
NeverMissing == ~(s.pc="Rejected" /\ Issue="Missing" /\ s.build=13)
NeverDuplicate == ~(s.pc="Rejected" /\ Issue="Duplicate")
NeverSibling == ~(s.pc="Rejected" /\ Issue="Sibling")
NeverHidden == ~(s.pc="Rejected" /\ Issue="HiddenWorker")
NeverOrphan == ~(s.pc="Rejected" /\ Issue="Orphan")
NeverMixed == ~(s.pc="Rejected" /\ Issue="Mixed")
NeverLateGap == ~(s.pc="Rejected" /\ s.build=14 /\ Issue="Gap")
NeverBystander == ~(s.pc="Rejected" /\ Issue="Bystander")
NeverMatch == ~(s.pc="Rejected" /\ Issue="NewMatch")
NeverRepriced == ~(s.pc="Rejected" /\ Issue="Repriced" /\ s.build=14)
=============================================================================
