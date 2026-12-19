---------------------------- MODULE MakerBook ----------------------------
EXTENDS Naturals, Sequences, FiniteSets
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES buy, tight, demand, fok, scans, first, second, turn, book
vars == <<buy, tight, demand, fok, scans, first, second, turn, book>>

\* Four opposite makers. The best price is the newest.
\* At price 100, IDs 2 and 3 tie on time and ID 1 was submitted later.
Ids == 1..4
Unit == 100000000
DustTail == second = "dust-tail"
Size == IF DustTail THEN 20*Unit ELSE Unit
Requested == IF DustTail THEN Size+1 ELSE demand*Unit
\* Prices in cents. Raw gross is floor(qty * cents / 100). Avoid overflowing
\* TLC's integers for whole tokens. Every price is a positive integer.
Price(i) == IF DustTail THEN (IF i = 4 THEN 50 ELSE 51)
            ELSE IF i # 4 THEN 10000 ELSE IF buy THEN 9900 ELSE 10100
Positive(qty, cents) == IF qty >= 100 THEN TRUE ELSE (qty*cents) \div 100 > 0
Stamp(i) == CASE i = 4 -> 4 [] i = 1 -> 3 [] OTHER -> 2
Kinds == {"usable", "excluded", "atExpiry", "ownPool", "dry", "expiredPool"}
Kind(i) == CASE i = 4 -> first [] i = 2 -> second [] OTHER -> "usable"
Now == 5
Expiry(i) == IF Kind(i) \in {"atExpiry", "expiredPool"} THEN Now ELSE Now+1
Owner(i) == IF Kind(i) \in {"ownPool", "expiredPool"} THEN "pool" ELSE "other"
PrincipalOf(owner) == IF owner = "pool" THEN "trader" ELSE owner
Start == [open |-> Ids, tape |-> <<>>, cancelled |-> {}, killed |-> FALSE,
          remaining |-> Requested]
Init ==
    /\ \/ /\ buy \in BOOLEAN /\ tight \in BOOLEAN /\ demand \in 1..4
          /\ scans \in {2, 4} /\ first \in Kinds /\ second \in Kinds
       \/ /\ buy = TRUE /\ tight = FALSE /\ demand = 2 /\ scans = 4
          /\ first = "usable" /\ second = "dust-tail"
    /\ fok \in BOOLEAN
    /\ turn = "ready" /\ book = Start

\* Candidate algorithm. Rank digits fit strictly in their own fields.
Key(i) ==
    LET level == IF buy THEN Price(i) ELSE 20000 - Price(i)
        tie == IF Fault = "reverse-id" THEN 5-i ELSE i
    IN 100*level + 10*Stamp(i) + tie
Limit == IF DustTail THEN 51 ELSE IF tight THEN (IF buy THEN 9900 ELSE 10100) ELSE 10000
Cross(i) == IF buy THEN Price(i) <= Limit ELSE Price(i) >= Limit
Visit(b, i, qty) ==
    IF Kind(i) = "excluded" \/ Now >= Expiry(i) THEN b
    ELSE IF PrincipalOf(Owner(i)) = "trader" \/ Kind(i) = "dry"
         THEN [b EXCEPT !.cancelled = @ \cup {i}, !.open = @ \ {i}]
         ELSE [b EXCEPT !.tape = Append(@, [id |-> i, px |-> Price(i), qty |-> qty]),
                        !.remaining = @ - qty,
                        !.open = @ \ {i}]
RECURSIVE Walk(_, _, _, _)
Walk(left, budget, b, countDust) ==
    IF left = {} \/ budget = 0 \/ b.remaining = 0 THEN b
    ELSE LET i == CHOOSE x \in left : \A y \in left : Key(x) <= Key(y)
             qty == IF Size < b.remaining THEN Size ELSE b.remaining
         \* Only a taker-bound tail can round to zero in these books.
         IN IF Cross(i) /\ (countDust \/ Positive(qty, Price(i)))
            THEN Walk(left \ {i}, budget-1, Visit(b, i, qty), countDust) ELSE b

\* Publish the private plan itself. A faulty separate preflight can count
\* a zero-gross tail that execution refuses, then publish a partial FOK.
Propose ==
    LET plan == Walk(Ids, scans, Start, FALSE)
        gate == IF Fault = "count-dust" THEN Walk(Ids, scans, Start, TRUE) ELSE plan
    IN IF fok /\ gate.remaining > 0 THEN [Start EXCEPT !.killed = TRUE] ELSE plan
Release ==
    /\ turn = "ready"
    /\ turn' \in {"returned", "trapped"}
    /\ book' = IC!Commit(book, Propose, turn' = "returned", TRUE)
    /\ UNCHANGED <<buy, tight, demand, fok, scans, first, second>>
Next == Release \/ (turn # "ready" /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars

\* Independent oracle for this fixture. Count earlier usable makers by
\* hand-ranked position. Do not call Key, Cross, Visit, Walk or Propose.
Position(i) == CASE i = 4 -> 1 [] i = 2 -> 2 [] i = 3 -> 3 [] i = 1 -> 4
InRange == {i \in Ids : Position(i) <= scans /\ (~tight \/ i = 4)}
Depth == {i \in InRange : Kind(i) = "usable"}
Ahead(i) == Cardinality({j \in Depth : Position(j) < Position(i)})
Reached == {i \in InRange : Ahead(i) < demand}
Taken == Reached \cap Depth
Removed == {i \in Reached : Kind(i) \in {"ownPool", "dry"}}
BookPriority ==
    IF turn # "returned" THEN book = Start
    ELSE IF fok /\ (DustTail \/ Cardinality(Depth) < demand)
         THEN book = [Start EXCEPT !.killed = TRUE]
         ELSE IF DustTail THEN
              book = [Start EXCEPT !.open = {1,2,3}, !.remaining = 1,
                      !.tape = <<[id |-> 4, px |-> 50, qty |-> 2000000000]>>]
         ELSE /\ ~book.killed /\ book.cancelled = Removed
              /\ book.open = Ids \ (Taken \cup Removed)
              /\ Len(book.tape) = Cardinality(Taken)
              /\ book.remaining = (demand - Cardinality(Taken))*Unit
              /\ \A i \in Taken :
                  book.tape[1+Ahead(i)] = [id |-> i, px |-> Price(i), qty |-> Unit]

NeverBidLadder == ~(~buy /\ fok /\ Len(book.tape) = 4)
NeverTieCut == ~(buy /\ demand = 2 /\ Len(book.tape) = 2
                 /\ first = "usable" /\ second = "usable")
NeverSelfCancel == ~(fok /\ first = "ownPool" /\ second = "atExpiry"
                     /\ 4 \in book.cancelled /\ Len(book.tape) = 2)
NeverSkipped == ~(~fok /\ first = "expiredPool" /\ second = "dry"
                  /\ 4 \in book.open /\ 2 \in book.cancelled /\ Len(book.tape) = 1)
NeverTruncated == ~(book.killed /\ scans = 2 /\ ~tight /\ first = "excluded"
                    /\ second = "usable" /\ demand = 2)
NeverCapKill == ~(book.killed /\ tight /\ first = "usable" /\ demand = 2)
NeverDustKill == ~(book.killed /\ DustTail)
NeverDustPartial == ~(~fok /\ DustTail /\ book.remaining = 1 /\ Len(book.tape) = 1)
NeverRollback == ~(turn = "trapped" /\ fok /\ ~tight /\ demand = 2
                   /\ scans = 4 /\ first = "ownPool" /\ second = "usable")
=========================================================================
