------------------------- MODULE RenewedInventory -------------------------
EXTENDS Naturals, Sequences, FiniteSets
Q == INSTANCE ICQuery
CONSTANT Bug
VARIABLES fault, when, limit, s
vars == <<fault,when,limit,s>>

\* Physical transactions 1..9. MaxID represents 2^64-1, with gaps.
\* Owner 1's first ordinary and both first renewals use request 1.
\* Only owner 2 has a fee hold. Owner 3 has no history.
MaxID == 9
Slots == 1..9
Who(t) == <<1,2,1,1,1,2,1,1,1>>[t]
Route(t) == <<4,5,4,5,5,4,7,7,7>>[t]
Zero(t) == <<TRUE,TRUE,FALSE,TRUE,FALSE,FALSE,TRUE,FALSE,TRUE>>[t]
Id(t) == <<1,1,4,8,MaxID,2,1,1,2>>[t]
Lane(t) == IF Route(t)#7 THEN 1 ELSE IF Zero(t) THEN 2 ELSE 3
Status(t) == CASE t=2 -> "hold" [] t \in {4,5,7} -> "released" [] OTHER -> "paid"
Key(t) == <<Who(t),IF Bug="Alias" THEN 1 ELSE Lane(t),Id(t)>>
High(a) == <<MaxID,2,0>>[a]
NextRequest(a) == <<MaxID,3,1>>[a]
Max(S) == IF S={} THEN 0 ELSE CHOOSE i \in S : \A j \in S : j<=i
Heads(S) == [lane \in 1..3 |-> Max({Id(t): t \in {i \in S: Lane(i)=lane}})]
Initial == <<MaxID,MaxID,MaxID>>
Full(a) == SelectSeq(<<9,8,7,6,5,4,3,2,1>>,LAMBDA i : Who(i)=a)
Open(rows) == SelectSeq(rows,LAMBDA i : Status(i)="hold")
Prefix(rows) == SubSeq(rows,1,IF limit<Len(rows) THEN limit ELSE Len(rows))
BeforeAfter == {"Missing","Duplicate","WrongSide","WrongOwner","Swapped","Block",
                "ChangedTerms","Gap","OrdinaryHigh","OpenRenewal","MixedVersion"}
AfterOnly == {"Drift","OtherAccount","Revision","Dropped","Repeat","WrongCursor",
              "EmptyStop","Filtered","Short","Reordered","FeedReceipt"}
Init ==
    /\ fault \in BeforeAfter \cup AfterOnly \cup {"None"}
    /\ when \in IF fault \in BeforeAfter THEN {13,14} ELSE {14}
    /\ limit \in IF fault="None" THEN {1,2,32} ELSE {1}
    /\ s=[pc |-> "Check", build |-> 13, owner |-> 1, through |-> Initial,
          examined |-> 0, visible |-> <<>>, frozen |-> <<>>, blank |-> FALSE]
Issue == IF s.build=when THEN fault ELSE "None"
Advance(x) == s'=x /\ UNCHANGED <<fault,when,limit>>
Reject == Advance([s EXCEPT !.pc="Rejected"])

\* Settlement order need not match physical order. The open index supplies
\* transaction 2. Compare the union with ordinary and renewal status reads.
Order == CASE Issue="Missing" -> <<1,3,4,5,6,8,9,2>>
           [] Issue="Duplicate" -> <<1,3,4,5,6,8,8,9,2>>
           [] OTHER -> <<1,3,4,5,6,8,7,9,2>>
Out(t) == IF t=8 /\ Issue="OpenRenewal" THEN "unknown" ELSE Status(t)
Terms(t) == [owner |-> Who(t), route |-> Route(t), zero |-> Zero(t),
             id |-> Id(t), gross |-> IF t=9 /\ Issue="Drift" THEN 41 ELSE 40,
             state |-> Out(t)]
Outcome(t) ==
    CASE Issue="WrongSide" /\ t=8 -> [Terms(t) EXCEPT !.zero=TRUE]
      [] Issue="WrongOwner" /\ t=8 -> [Terms(t) EXCEPT !.owner=2]
      [] Issue="ChangedTerms" /\ t=9 -> [Terms(t) EXCEPT !.gross=41]
      [] Issue="Swapped" /\ t \in {7,8} -> Terms(15-t)
      [] OTHER -> Terms(t)
\* Both renewal directions can have block 0 on their own ledger. The
\* physical slot is the receipt's abstract memo, distinct from request ID.
Receipt(t) == <<Zero(t),IF t \in {8,9} THEN 0 ELSE t,t,Terms(t).gross>>
ArchiveProof(t) == IF t=8 /\ Issue="Block" THEN Receipt(9) ELSE Receipt(t)
AllSlots == {Order[i]:i \in DOMAIN Order}
Coverage == /\ Len(Order)=9 /\ AllSlots=Slots
            /\ Cardinality({Key(t):t \in AllSlots})=9
            /\ \A a \in 1..3 :
                 LET h == Heads({t \in AllSlots:Who(t)=a})
                 IN /\ h[1]=High(a)
                    /\ \A lane \in {2,3} :
                        {Id(t):t \in {i \in AllSlots:Who(i)=a /\ Lane(i)=lane}} =
                           1..(IF a=1 /\ lane=2 /\ Issue="Gap" THEN 3 ELSE h[lane])
OutcomeMatch == \A t \in AllSlots : Outcome(t)=Terms(t)
ProofMatch == \A t \in AllSlots : Out(t)="paid" => ArchiveProof(t)=Receipt(t)
Settled == \A t \in AllSlots : Out(t) \in {"paid","released"} \/
                     (Out(t)="hold" /\ Route(t)=5)
HighMatch ==
    \A a \in 1..3 :
        LET h == High(a)
            next == IF a=1 /\ Issue="OrdinaryHigh" THEN 0 ELSE NextRequest(a)
        IN next=IF h=MaxID /\ Bug#"Overflow" THEN MaxID ELSE h+1
Image == [t \in Slots |-> Terms(t)]
Stamp == <<"V6","pool",17,"ledger0","ledger1",s.build,40>>
Read(actor,drift) ==
    LET snap == [i \in {"pool"} |-> Q!Image(1,TRUE,IF drift THEN Append(Stamp,1) ELSE Stamp)]
    IN Q!Enter("Spec",snap,"query","pool",actor,"ordinary")
Stable == \A t \in AllSlots : Read(Who(t),t=8 /\ Issue="MixedVersion").work=Stamp
Check ==
    /\ s.pc="Check"
    /\ IF (Coverage \/ Bug="Coverage") /\ (OutcomeMatch \/ Bug="Join")
          /\ (ProofMatch \/ Bug="Proof") /\ (Settled \/ Bug="Settled")
          /\ HighMatch /\ (Stable \/ Bug="Scope")
          /\ (s.build=13 \/ Image=s.frozen \/ Bug="Preserve")
       THEN Advance([s EXCEPT !.pc=IF s.build=13 THEN "Frozen" ELSE "Page",
                              !.frozen=IF s.build=13 THEN Image ELSE @])
       ELSE Reject
Keep ==
    /\ s.pc="Frozen"
    /\ Advance([s EXCEPT !.build=14,!.pc="Check"])

\* Merge three descending request sequences by the largest physical slot.
RECURSIVE Merge(_,_)
Merge(S,n) ==
    IF S={} \/ n=0 THEN <<>>
    ELSE LET h == Heads(S)
             t == Max({i \in S:Id(i)=h[Lane(i)]})
         IN <<t>> \o Merge(S \ {t},n-1)
Rest == SubSeq(Full(s.owner),s.examined+1,Len(Full(s.owner)))
SetOf(rows) == {rows[i]: i \in DOMAIN rows}
Frame(pending) ==
    LET drift == Issue="Revision" /\ pending /\ s.examined=1
        actor == IF Issue="OtherAccount" /\ pending THEN 2 ELSE s.owner
    IN Read(actor,drift)
Page ==
    /\ s.pc="Page"
    /\ LET eligible == {t \in Slots:Who(t)=s.owner /\ Id(t)<=s.through[Lane(t)]}
           batch == Merge(eligible,limit)
           left == eligible \ SetOf(batch)
           last == left={}
           filtered == CASE Issue="Filtered" /\ s.owner=2 -> <<>>
                         [] Issue="Repeat" -> batch \o batch
                         [] OTHER -> Open(batch)
           entries == CASE Issue="Reordered" -> <<1>>
                        [] Issue="Dropped" -> <<>>
                        [] OTHER -> batch
           actual == [i \in DOMAIN entries |->
                         IF Issue="FeedReceipt" /\ entries[i]=8 THEN Terms(7)
                         ELSE Terms(entries[i])]
           expected == Prefix(Rest)
           examined == IF Issue="Short" THEN 0 ELSE Len(batch)
           next == IF Issue="WrongCursor" THEN Initial ELSE Heads(left)
           stop == last \/ (Issue="EmptyStop" /\ filtered= <<>>)
           stable == \A p \in BOOLEAN :
                         Frame(p).work=Stamp /\ Frame(p).sender=s.owner
           shape == /\ entries=expected /\ examined=Len(expected)
                    /\ actual=[i \in DOMAIN expected |-> s.frozen[expected[i]]]
           links == next=Heads(SetOf(Rest) \ SetOf(expected)) /\ stop=(Len(expected)=Len(Rest))
       IN IF (stable \/ Bug="Scope") /\ (shape \/ Bug="Page")
             /\ (filtered=Open(expected) \/ Bug="Pending") /\ (links \/ Bug="Cursor")
          THEN Advance([s EXCEPT !.pc=IF stop THEN "End" ELSE "Page",
                        !.through=next,!.examined=@+examined,!.visible=@ \o filtered,
                        !.blank=(@ \/ (s.owner=2 /\ ~stop /\ filtered= <<>>))])
          ELSE Reject
End ==
    /\ s.pc="End"
    /\ Advance([s EXCEPT !.owner=@+1,!.pc=IF s.owner=3 THEN "Accepted" ELSE "Page",
                !.through=Initial,!.examined=0,!.visible= <<>>])
Next == Check \/ Keep \/ Page \/ End \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

RenewedSnapshot ==
    /\ (s.pc="Frozen" => Issue="None")
    /\ (s.pc="Accepted" => fault="None" /\ s.frozen=Image)
    /\ (s.pc="Rejected" => Issue#"None")
    /\ (s.pc \in {"Page","End"} =>
          /\ s.frozen=Image
          /\ s.examined<=Len(Full(s.owner))
          /\ s.visible=Open(SubSeq(Full(s.owner),1,s.examined))
          /\ (s.examined>0 => s.through=Heads(SetOf(Rest)))
          /\ (s.pc="End" => Rest= <<>>))
NeverMerged == ~(s.pc="Accepted" /\ limit=2)
NeverBlank == ~(s.pc="Accepted" /\ limit=1 /\ s.blank)
NeverMax == ~(s.pc="Accepted" /\ limit=32 /\ High(1)=MaxID)
NeverGap == ~(s.pc="Rejected" /\ fault="Gap" /\ when=13)
NeverReceipt == ~(s.pc="Rejected" /\ fault="Block" /\ when=14)
NeverDirection == ~(s.pc="Rejected" /\ fault="WrongSide")
NeverStale == ~(s.pc="Rejected" /\ fault="Revision" /\ s.examined=1)
NeverUnknown == ~(s.pc="Rejected" /\ fault="OpenRenewal")
NeverChanged == ~(s.pc="Rejected" /\ fault="Drift")
===============================================================================
