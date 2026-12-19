----------------------------- MODULE Standings -----------------------------
EXTENDS Integers, FiniteSets, Sequences
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES closePrice, validCut, withdrewBefore, view, draft, order, restart,
          livePrice, paid, public
vars == <<closePrice, validCut, withdrewBefore, view, draft, order, restart,
          livePrice, paid, public>>

\* Prices and cash in cents. Alice and Bo each spent 100.10 of a 250
\* grant on one SOL. Cy held cash. Account 4 is seeded by the operator.
People == 1..4
Accounts(out) ==
    [i \in People |->
       [cash |-> CASE i = 1 -> 14990 - out [] i = 2 -> 14990
                   [] i = 3 -> 25000 [] OTHER -> 75000,
        sol |-> IF i <= 2 THEN 1 ELSE 0, grant |-> 25000,
        retired |-> IF i = 1 THEN out ELSE 0, eligible |-> i # 4]]
Blank == [i \in {} |-> 0]
Init ==
    /\ closePrice \in {10000, 11000} /\ validCut \in BOOLEAN
    /\ withdrewBefore \in {0, 10000}
    /\ livePrice = closePrice /\ paid = withdrewBefore
    /\ view = [px |-> closePrice, rows |-> Accounts(withdrewBefore), ok |-> validCut]
    /\ draft = Blank /\ order = <<>> /\ restart = 0 /\ public = Blank

\* A late live price and an ordinary cash exit may occur between any
\* pages. A restart loses caches while retaining the cut and draft.
Move ==
    /\ ~validCut \/ Len(order) > 0
    /\ livePrice = closePrice /\ livePrice' = 21000 - livePrice
    /\ UNCHANGED <<closePrice, validCut, withdrewBefore, view, draft, order, restart, paid, public>>
Exit ==
    /\ ~validCut \/ Len(order) > 0
    /\ paid = 0 /\ paid' = 10000
    /\ UNCHANGED <<closePrice, validCut, withdrewBefore, view, draft, order, restart, livePrice, public>>
Resume ==
    /\ restart = 0 /\ Len(order) \in 1..3
    /\ restart' = IF livePrice # closePrice /\ paid = 10000 THEN 2 ELSE 1
    /\ view' = IF Fault = "recut"
               THEN [view EXCEPT !.px = livePrice, !.rows = Accounts(paid)] ELSE view
    /\ UNCHANGED <<closePrice, validCut, withdrewBefore, draft, order, livePrice, paid, public>>

Score(i) ==
    LET a == view.rows[i]
        p == IF Fault = "mixed" THEN livePrice ELSE view.px
        retired == IF Fault = "omit" THEN 0 ELSE a.retired
    IN a.cash + a.sol * p + retired - a.grant

RangeOfOrder == {order[i] : i \in DOMAIN order}
Page ==
    /\ view.ok \/ Fault = "stale"
    /\ \E i \in People \ RangeOfOrder :
        LET include == view.rows[i].eligible \/ Fault = "seed"
            updated == [k \in DOMAIN draft \cup {i} |->
                        IF k = i THEN Score(i) ELSE draft[k]]
        IN /\ draft' = IF include THEN updated ELSE draft
           /\ order' = Append(order, i)
    /\ UNCHANGED <<closePrice, validCut, withdrewBefore, view, restart, livePrice, paid, public>>

Rank(i) == 1 + Cardinality({k \in DOMAIN draft :
                   draft[k] > draft[i] \/
                   (Fault = "split" /\ draft[k] = draft[i] /\ k < i)})
Publish ==
    /\ Len(order) = 4 \/ (Fault = "partial" /\ Len(order) = 2)
    /\ public = Blank
    /\ LET board == [i \in DOMAIN draft |-> <<draft[i], Rank(i)>>]
       IN \E ok \in BOOLEAN : public' = IC!Commit(public, board, ok, TRUE)
    /\ UNCHANGED <<closePrice, validCut, withdrewBefore, view, draft, order, restart, livePrice, paid>>
Next == Move \/ Exit \/ Resume \/ Page \/ Publish \/ UNCHANGED vars

\* Hard-coded expectations from terminal holdings, independent of Score,
\* the inclusion filter, pagination, rank algorithm and publication order.
Expected ==
    IF closePrice = 11000 THEN <<<<990,1>>, <<990,1>>, <<0,3>>>>
    ELSE <<<<-10,2>>, <<-10,2>>, <<0,1>>>>
CommonStandings ==
    /\ view.px = closePrice /\ view.rows = Accounts(withdrewBefore)
    /\ ~validCut => order = <<>> /\ public = Blank
    /\ RangeOfOrder \cap {1,2,3} = DOMAIN draft
    /\ Cardinality(RangeOfOrder) = Len(order)
    /\ \A i \in DOMAIN draft : draft[i] = Expected[i][1]
    /\ public # Blank => validCut /\ Len(order) = 4 /\ public = Expected

NeverTiedLeaders == ~(restart = 2 /\ order = <<2,4,3,1>> /\ public # Blank
                       /\ closePrice = 11000 /\ livePrice = 10000)
NeverCashAhead == ~(public # Blank /\ closePrice = 10000 /\ withdrewBefore = 10000)
NeverLiveExit == ~(public # Blank /\ withdrewBefore = 0 /\ paid = 10000 /\ restart = 2)
NeverDeferred == ~(~validCut /\ livePrice # closePrice /\ public = Blank /\ paid = 10000)
=============================================================================
