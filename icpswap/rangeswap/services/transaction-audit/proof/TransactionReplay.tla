--------------------------- MODULE TransactionReplay ---------------------------
EXTENDS Naturals, Sequences
R == INSTANCE Rechain
CONSTANT Bug
VARIABLES source, cursor, local, cut, order, publicPrice, outcome
vars == <<source,cursor,local,cut,order,publicPrice,outcome>>
Owners == <<"book">>
Slots == 1..5
Zeros == [i \in Slots |-> 0]
Initial == [book |-> [price |-> Zeros, settled |-> <<>>]]
Event(slot,price,settle) == [slot |-> slot,price |-> price,settle |-> settle]
\* A zero price means no decision in this event. Slot 3 was decided on
\* the old release. Slot 4 changes the market before slot 3's reply.
History == <<Event(1,11,FALSE), Event(2,12,TRUE), Event(3,13,FALSE),
             Event(1,0,TRUE), Event(4,14,TRUE), Event(3,0,TRUE), Event(5,15,TRUE)>>
Reduce(owner,b,a) ==
   R!Accept([b EXCEPT !.price[a.slot] = IF a.price > 0 THEN a.price ELSE @,
                     !.settled = IF a.settle THEN Append(@,a.slot) ELSE @])
Init ==
    /\ source = R!Start(Initial) /\ local = Initial
    /\ cursor = 0 /\ cut \in {0,4}
    /\ order = <<>> /\ publicPrice = Zeros /\ outcome = "Open"
Write ==
    /\ Len(source.history) < Len(History)
    /\ source' = R!Dispatch(source,Owners,History[Len(source.history)+1],Reduce,TRUE,FALSE).state
    /\ UNCHANGED <<cursor,local,cut,order,publicPrice,outcome>>
Ready == Len(source.history) = Len(History) /\ outcome = "Open"
Read ==
    /\ Ready /\ cursor < Len(History)
    /\ \E fault \in {"OK","Height","Hash"} :
       LET i == cursor+1
           a == source.history[i]
           wrong == cut = i /\ fault # "OK"
           allowed == ~wrong \/ Bug = fault
           step == R!Transition(local,Owners,a,Reduce,FALSE)
           captured == IF i <= cut /\ Bug # "Invent" THEN 0
                       ELSE IF Bug = "Later" /\ a.slot = 3 THEN 14 ELSE a.price
           visible == [publicPrice EXCEPT ![a.slot] = IF a.price > 0 THEN captured ELSE @]
           emitted == IF a.settle THEN Append(order,a.slot) ELSE order
           sequence == IF i = cut /\ Bug # "Order" THEN <<1,2>> ELSE emitted
       IN /\ cursor' = IF allowed THEN i ELSE cursor
          /\ local' = IF allowed THEN step.state ELSE local
          /\ order' = IF allowed THEN sequence ELSE order
          /\ publicPrice' = IF allowed THEN visible ELSE publicPrice
          /\ outcome' = IF ~allowed THEN "Denied" ELSE IF wrong THEN "Wrong" ELSE "Open"
    /\ UNCHANGED <<source,cut>>
Finish ==
    /\ Ready /\ (cursor = Len(History) \/ Bug = "Prefix")
    /\ outcome' = "Accepted"
    /\ UNCHANGED <<source,local,cursor,cut,order,publicPrice>>
Done == /\ outcome # "Open" /\ UNCHANGED vars
Spec == Init /\ [][Write \/ Read \/ Finish \/ Done]_vars
Enriched == [s \in Slots |-> IF publicPrice[s] = 0 /\ Bug # "Omit"
                              THEN local.book.price[s] ELSE publicPrice[s]]
SafeReplay ==
    /\ outcome # "Wrong"
    /\ (outcome = "Accepted" =>
          /\ cursor = Len(History) /\ local = source.memory
          /\ R!Replays(Initial,Owners,Reduce,source)
          /\ order = IF cut=0 THEN <<2,1,4,3,5>> ELSE <<1,2,4,3,5>>
          /\ publicPrice = [s \in Slots |-> IF cut=4 /\ s<=3 THEN 0 ELSE s+10]
          /\ Enriched = [s \in Slots |-> s+10])
NeverFresh == ~(outcome = "Accepted" /\ cut = 0)
NeverEnriched == ~(outcome = "Accepted" /\ cut = 4 /\ publicPrice[3] = 0 /\ Enriched[3] = 13)
NeverRefused == ~(outcome = "Denied" /\ cursor = 3)
=============================================================================
