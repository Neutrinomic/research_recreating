------------------------ MODULE JourneyLiveCapacity ------------------------
EXTENDS ICClock

\* Worst service budget for the last available builder slot. The older
\* proposals can become due in any order. Model their count as each takes
\* only one successful close, and a new builder cannot join until this
\* one exits. No manual service. Time is charged at the maximum assumed
\* gap between SUCCESSFUL callbacks, including the first after submit.
\* Faster gaps cannot hurt this bound since every possible interleaving
\* with the older closes is admitted. No real-time scheduler guarantee.
CONSTANT Slow
Page == 128
Slots == 16
Day == 86400
Pages(n) == (n + Page - 1) \div Page
Budget(n) == Slots - 1 + Pages(n)
Gap(n) == (Day - 1) \div Budget(n) + (IF Slow THEN 1 ELSE 0)

VARIABLES clock, high, older, cursor, status
vars == <<clock, high, older, cursor, status>>
time == Now(clock,"governance")

Init ==
    /\ high \in {1000,10000}
    /\ clock = Start({"governance"},0)
    /\ older = Slots - 1 /\ cursor = 0 /\ status = "Building"

Wake ==
    LET at == time + Gap(high)
        last == cursor + Page >= high
    IN /\ status = "Building"
       /\ clock' = Advance(clock,"governance",at)
       /\ UNCHANGED high
       /\ \/ /\ older > 0
             /\ older' = older - 1 /\ UNCHANGED <<cursor,status>>
          \/ /\ UNCHANGED older
             /\ IF at >= Day
                THEN /\ status' = "Cancelled" /\ UNCHANGED cursor
                ELSE /\ cursor' = IF last THEN high ELSE cursor + Page
                     /\ status' = IF last THEN "Published" ELSE "Building"

Next == Wake \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars /\ WF_vars(Wake)
WithinBudget ==
    /\ time <= Budget(high) * Gap(high)
    /\ (status = "Published" => cursor = high /\ time < Day)
FullRoll == (status = "Building") ~> (status = "Published")
NeverLaunch == ~(high = 1000 /\ older = 0 /\ status = "Published")
NeverGrowth == ~(high = 10000 /\ older = 0 /\ status = "Published")
=============================================================================
