---------------------------- MODULE PayoutQueue ----------------------------
EXTENDS Naturals, Sequences, FiniteSets
Q == INSTANCE ICQuery
CONSTANT Bug
VARIABLES sample, fault, width, s
vars == <<sample,fault,width,s>>

\* Rows in descending admission order. Slots 1, 7 and 8 all use ID 1.
\* A second leg on a swap or LP operation has its own payment state.
History == CASE sample="All" -> <<8,7,6,5,4,3,2,1>>
             [] sample="Tail" -> <<8,7,6,5,4>>
             [] sample="Small" -> <<1>>
             [] OTHER -> <<>>
Lane(t) == IF t=8 THEN 2 ELSE IF t=7 THEN 1 ELSE 0
Id(t) == IF t>6 THEN 1 ELSE IF fault="Repeated" /\ t=1 THEN 2 ELSE t
Keys(rows) == {<<IF Bug="Alias" THEN 0 ELSE Lane(rows[i]), Id(rows[i])>> : i \in DOMAIN rows}
Legs(t) == << <<11,12>>, <<8,9,10>>, <<6,7>>, <<5>>, <<4>>, <<3>>, <<2>>, <<1>> >>[t]
Position(k) == <<1,1,1,2,0,1,2,0,1,2,1,2>>[k]
Asset(k) == <<1,0,1,0,0,0,1,1,0,1,0,1>>[k]
Gross(k) == <<11,13,9,1,3,1,17,37,5,7,19,23>>[k]
State(k) == <<"sent","unknown","paid","dust","reserved","dust",
              "disputed","paid","paid","reserved","feeHold","reserved">>[k]
Open(k) == State(k) \in {"reserved","sent","unknown","feeHold","disputed"}
Pending(t) == \E i \in DOMAIN Legs(t) : Open(Legs(t)[i])
Show(k) == /\ Position(k)#0 \/ Bug="Funding"
           /\ Open(k) \/ Bug="Closed"
           /\ Position(k)#2 \/ Bug#"Second"
           /\ State(k)#"unknown" \/ Bug#"Unknown"
RECURSIVE Items(_), Amount(_,_)
Items(rows) == IF rows= <<>> THEN <<>> ELSE
    SelectSeq(Legs(Head(rows)),LAMBDA k : Show(k)) \o Items(Tail(rows))
Amount(items,a) == IF items= <<>> THEN 0 ELSE
    LET k == Head(items)
    IN Amount(Tail(items),a) + (IF Asset(k)=a THEN Gross(k) - (IF Bug="Net" THEN 1 ELSE 0) ELSE 0)
Totals(items) == <<Amount(items,0),Amount(items,1)>>

\* Independent oracle and signed balance observations. Each fee is one.
Expected == CASE sample="All" -> <<1,2,7,10,11,12>>
              [] sample="Tail" -> <<1,2>>
              [] sample="Small" -> <<11,12>>
              [] OTHER -> <<>>
Held == CASE sample="All" -> <<32,58>> [] sample="Tail" -> <<13,11>>
          [] sample="Small" -> <<19,23>> [] OTHER -> <<0,0>>
Observed == IF fault="Missing" THEN <<32,59>> ELSE Held
Budget == IF fault="Limit" THEN 2 ELSE IF sample="Small" THEN 1 ELSE 8
Pin == [registry |-> 1, pool |-> 2, creation |-> 3, ledgers |-> <<4,5>>,
        records |-> 12, reserved |-> Observed, pendingOnly |-> TRUE]
Frame ==
    LET issue == IF s.pages=1 THEN fault ELSE "None"
        owner == IF issue="Owner" THEN 8 ELSE 7
        work == CASE issue="Revision" -> [Pin EXCEPT !.records=13]
                  [] issue="Pool" -> [Pin EXCEPT !.pool=6]
                  [] issue="Creation" -> [Pin EXCEPT !.creation=4]
                  [] issue="Ledger" -> [Pin EXCEPT !.ledgers= <<5,4>>]
                  [] issue="Filter" -> [Pin EXCEPT !.pendingOnly=FALSE]
                  [] OTHER -> Pin
    IN Q!Enter("Spec",[i \in {2} |-> Q!Image(1,TRUE,work)],"query",2,owner,"ordinary")

Blank == [pc |-> "Read", pages |-> 0, examined |-> 0, rows |-> <<>>,
          items |-> <<>>, emptyHop |-> FALSE, published |-> <<>>]
Init ==
    /\ fault \in {"None","Owner","Revision","Pool","Creation","Ledger","Filter",
                  "Limit","Disconnect","Order","Repeated","Missing","Interrupted"}
    /\ sample \in IF fault="None" THEN {"All","Tail","Small","Empty"} ELSE {"All"}
    /\ width \in IF fault="None" THEN {1,2} ELSE {2}
    /\ s=Blank
Discard == s'=[Blank EXCEPT !.pc="Discarded",
                !.published=IF Bug="Partial" THEN s.items ELSE <<>>]

\* The opaque continuation denotes the next physical slice. A reordered
\* response exchanges slots 3 and 2 across a page boundary, preserving sums.
Read ==
    /\ s.pc="Read"
    /\ UNCHANGED <<sample,fault,width>>
    /\ IF s.pages=Budget /\ Bug#"Budget" THEN Discard ELSE
       LET n == IF s.examined+width>Len(History) THEN Len(History) ELSE s.examined+width
           feed == IF fault="Order" THEN <<8,7,6,5,4,2,3,1>> ELSE History
           page == SelectSeq(SubSeq(feed,s.examined+1,n),LAMBDA t : Pending(t))
           rows == s.rows \o page
           items == s.items \o Items(page)
           ordered == \A i \in 2..Len(rows) : rows[i-1]>rows[i]
           scoped == Frame.sender=7 /\ Frame.work=Pin
           exhausted == n=Len(History)
           stop == exhausted \/ (Bug="Empty" /\ page= <<>>)
           online == ~(fault="Disconnect" /\ exhausted) /\ ~(fault="Interrupted" /\ s.pages=1)
           valid == /\ scoped \/ Bug="Scope"
                    /\ online \/ Bug="Connection"
                    /\ ordered \/ Bug="Order"
                    /\ Cardinality(Keys(rows))=Len(rows) \/ Bug="Repeat"
                    /\ ~stop \/ Totals(items)=Observed \/ Bug="Balances"
       IN IF ~valid THEN Discard ELSE
          s'=[s EXCEPT !.pages=@+1, !.examined=n, !.rows=rows, !.items=items,
              !.emptyHop=(@ \/ (~exhausted /\ page= <<>>)),
              !.pc=IF stop THEN "Done" ELSE "Read",
              !.published=IF stop THEN <<Pin,items,"gross",Totals(items)>> ELSE <<>>]
Next == Read \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

CompleteQueue ==
    /\ (s.pc="Done" => /\ fault="None" /\ s.examined=Len(History) /\ s.pages<=Budget
                        /\ s.published= <<Pin,Expected,"gross",Held>>)
    /\ (s.pc#"Done" => s.published= <<>>)
    /\ (s.pc="Discarded" => fault#"None" /\ s.items= <<>>)
NeverMixed == ~(s.pc="Done" /\ sample="All" /\ width=2 /\ s.emptyHop)
NeverTail == ~(s.pc="Done" /\ sample="Tail" /\ s.emptyHop /\ s.pages=3)
NeverPair == ~(s.pc="Done" /\ sample="Small" /\ s.pages=1)
NeverZero == ~(s.pc="Done" /\ sample="Empty")
NeverStale == ~(s.pc="Discarded" /\ fault="Revision")
NeverChanged == ~(s.pc="Discarded" /\ fault="Owner")
NeverOrder == ~(s.pc="Discarded" /\ fault="Order")
NeverLimited == ~(s.pc="Discarded" /\ fault="Limit")
NeverOffline == ~(s.pc="Discarded" /\ fault="Disconnect")
NeverMissing == ~(s.pc="Discarded" /\ fault="Missing")
=============================================================================
