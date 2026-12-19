------------------------------ MODULE BuyerRefresh ------------------------------
EXTENDS Naturals, FiniteSets, ICRules, ICClock
CONSTANT Fault
VARIABLES sample, pending, book, clock, frozen, phase, response
vars == <<sample,pending,book,clock,frozen,phase,response>>

\* One unit is 0.1 ICP. Authenticated ledger reads were started while open.
\* Calls 1, 2 and 3 belong to Alice and can finish in any order.
Actors == 1..4
Owner == <<1,1,1,2,4>>
First == IF sample = "Few" THEN <<5,5,0,0>> ELSE <<5,5,5,0>>
Balance == CASE sample = "Example" -> <<5,25,25,5,0>>
             [] sample = "Few" -> <<5,25,25,10,0>>
             [] OTHER -> <<5,25,25,28,11>>
Paid == <<25,Balance[4],First[3],Balance[5]>>
Cap == IF sample \in {"Example","Few"} THEN 120 ELSE 56
Lower == IF sample \in {"Example","Few"} THEN 2 ELSE 5
Upper == IF sample \in {"Example","Few"} THEN 30 ELSE 25
Seats == IF sample = "NoSeats" THEN 3 ELSE 4
Min(x,y) == IF x < y THEN x ELSE y
Sum(a) == a[1]+a[2]+a[3]+a[4]
Count(a) == Cardinality({i \in Actors: a[i] > 0})
Total == book.total
Enough == Total >= 30 /\ book.users >= 3
Due == ~Live(clock,"swap",1) \/ Total >= Cap
Init ==
    /\ sample \in {"Example","Few","Contended","NoSeats"}
    /\ pending = 1..5
    /\ book = [bids |-> First, total |-> Sum(First), users |-> Count(First)]
    /\ clock = Start({"swap"},0)
    /\ phase = "Open" /\ frozen = <<>> /\ response = "Idle"

Return(j) ==
    /\ j \in pending
    /\ pending' = pending \ {j}
    /\ LET i == Owner[j]
           old == book.bids[i]
           amount == Balance[j]
           room == IF Fault = "Quote" THEN Cap-Sum(First) ELSE Cap-Total
           delta == IF Fault = "Twice" THEN amount
                    ELSE IF amount > old THEN amount-old ELSE 0
           bid == Min(Upper,old + Min(room,delta))
           live == (phase = "Open" /\ ~Due) \/ (Fault = "Late" /\ phase # "Open")
           space == old > 0 \/ book.users < Seats \/ Fault = "NoLimit"
           ok == live /\ space /\ (Fault # "First" \/ old = 0)
                   /\ bid > old /\ (bid >= Lower \/ Fault = "Dust")
           expected == IF old > 0 THEN 0 ELSE 1
           next == [book EXCEPT !.bids[i] = bid, !.total = @ + (bid-old),
                        !.users = @ + (IF Fault = "Recount" THEN 1 ELSE expected)]
       IN /\ book' = Commit(book,next,ok,TRUE)
          /\ response' = CASE ~live -> "Late"
                           [] ~space -> "NoSeats"
                           [] amount < old -> "Older"
                           [] amount = old -> "Retry"
                           [] bid < Lower /\ bid > 0 -> "Dust"
                           [] ok /\ old = 0 -> "New"
                           [] ok /\ book.users = Seats -> "FullRefresh"
                           [] ok /\ bid < amount -> "Clipped"
                           [] OTHER -> "Updated"
    /\ UNCHANGED <<sample,clock,frozen,phase>>

EndTime ==
    /\ Live(clock,"swap",1) /\ clock' = Advance(clock,"swap",1)
    /\ UNCHANGED <<sample,pending,book,frozen,phase,response>>
Close ==
    /\ phase = "Open" /\ Due
    /\ phase' = IF Enough \/ (Fault = "Count" /\ Total >= 30)
                THEN "Commit" ELSE "Abort"
    /\ frozen' = book
    /\ UNCHANGED <<sample,pending,book,clock,response>>
Next == EndTime \/ Close \/ (\E j \in pending : Return(j)) \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
BuyerRefreshSafe ==
    /\ book.users = Count(book.bids) /\ book.users <= Seats
    /\ Total = Sum(book.bids) /\ Total <= Cap
    /\ \A i \in Actors :
          /\ book.bids[i] \in First[i]..Min(Upper,Paid[i])
          /\ book.bids[i] = 0 \/ book.bids[i] >= Lower
    \* A service which always returns the old accepted amount is unsafe
    \* for participation, even if it never exceeds its limits.
    /\ (sample = "Example" /\ Live(clock,"swap",1) /\ 2 \notin pending =>
        book.bids[1] = 25 /\ Total = 35)
    /\ (phase # "Open" => (book = frozen /\ (phase = "Commit") = Enough))

NeverExample == ~(sample = "Example" /\ phase = "Commit" /\ Total = 35 /\ book.users = 3)
NeverAbort == ~(sample = "Example" /\ phase = "Abort" /\ Total = 15)
NeverAtCap == ~(phase = "Commit" /\ Total = Cap)
NeverTooFew == ~(phase = "Abort" /\ Total >= 30 /\ book.users < 3)
NeverOld == response # "Older"
NeverRepeat == ~(response = "Retry" /\ book.bids[1] = 25)
NeverClipped == response # "Clipped"
NeverFull == response # "FullRefresh"
NeverRefused == response # "NoSeats"
NeverShort == ~(response = "Dust" /\ Total = Cap-1 /\ book.bids[4] = 0)
NeverLate == ~(response = "Late" /\ phase # "Open")
NeverNew == response # "New"
==============================================================================
