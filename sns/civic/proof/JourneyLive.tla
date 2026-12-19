---------------------------- MODULE JourneyLive ----------------------------
EXTENDS ICRules, Naturals, FiniteSets

\* Timer / manual continuation projection of council/ballot.rs. Three
\* accepted submissions are possible, with two simultaneous slots and two
\* pages per roll. Assume eligible, distinct funded proposers, admission
\* headroom, contiguous rows and successful reserved writes. Each step is
\* atomic. Stale calls and traps that leave no state change can stutter.
\*
\* One tick represents a quarter day. Saturating countdowns preserve the
\* inclusive expiry boundary without an unbounded absolute clock. Use an
\* unextended motion voting window. No further votes, early closes, or
\* helpers are required. Ballot.tla covers the separate voting rules.
CONSTANTS Timely, Helpers, SkipDue, TrapMode
Ids == 1..3
Slots == 2
Pages == 2
Day == 4
Voting == 4 * Day

VARIABLES polls, held, builder, due, trapAt
vars == <<polls, held, builder, due, trapAt>>
Row(stage, left, pages) == [stage |-> stage, left |-> left, pages |-> pages]
Building == {i \in Ids : polls[i].stage = "Building"}
Open == {i \in Ids : polls[i].stage = "Open"}
Expired == {i \in Open : polls[i].left = 0}
Active == Open \cup Building

Init ==
    /\ polls = [i \in Ids |-> Row("Absent",0,0)]
    /\ held = {} /\ builder = 0 /\ due = FALSE /\ trapAt = 0

Submit(i) ==
    /\ polls[i].stage = "Absent"
    /\ IF i = 1 THEN TRUE ELSE polls[i-1].stage # "Absent"
    /\ builder = 0 /\ Cardinality(held) < Slots
    /\ polls' = [polls EXCEPT ![i] = Row("Building",Day,Pages)]
    /\ builder' = i /\ held' = held \cup {i}
    /\ UNCHANGED <<due,trapAt>>

\* With arbitrary delay, any number of ticks can elapse before a wake.
\* Timely bounds both the initial delay and the gap between successful
\* wakes to one tick. Three opportunities then precede the day cutoff.
\* A clock jump is several ticks without service. There is still just
\* one pending wake. Check expiry at actual service time and rearm from
\* then, without replaying missed intervals against the old timestamps.
Armed == trapAt = 0 \/ TrapMode # "Dropped"
Tick ==
    /\ ~Timely \/ ~due
    /\ due' = Armed
    /\ polls' = [i \in Ids |-> IF polls[i].left = 0 THEN polls[i]
                               ELSE [polls[i] EXCEPT !.left = @ - 1]]
    /\ UNCHANGED <<held,builder,trapAt>>

Service(i, returns) ==
    LET p == polls[i]
        end == p.left = 0
        next == IF end THEN Row(IF i = builder THEN "Cancelled" ELSE "Decided",0,0)
                ELSE IF p.pages = 1 THEN Row("Open",Voting,0)
                ELSE [p EXCEPT !.pages = @ - 1]
    IN /\ i \in Expired \cup Building
       /\ polls' = Commit(polls,[polls EXCEPT ![i] = next],returns,TRUE)
       /\ held' = Commit(held,IF end THEN held \ {i} ELSE held,returns,TRUE)
       /\ builder' = Commit(builder,IF i = builder /\ next.pages = 0 THEN 0
                                    ELSE builder,returns,TRUE)

\* A single trap on a builder scan rolls back all edits, including a
\* same-message one-shot rearm. In Guarded mode we assume SDK cleanup
\* drops the restored guard and arms a fresh one-shot. Dropped loses it.
\* No guarantee if cleanup fails or each successive wake traps.
Trap ==
    /\ TrapMode # "None" /\ trapAt = 0 /\ due
    /\ builder # 0 /\ Expired = {}
    /\ trapAt' = builder /\ due' = FALSE
    /\ Service(builder,FALSE)

\* Governance advance() closes the first expired active proposal by
\* submission order or scans ONE builder page.
\* A late builder scan cancels. Even an idle wake consumes the timer.
\* Fault: keep waking but skip the expired head when a builder also waits.
Wake ==
    /\ due /\ due' = FALSE /\ UNCHANGED trapAt
    /\ IF Expired # {}
       THEN IF SkipDue /\ builder # 0 THEN UNCHANGED <<polls,held,builder>>
            ELSE \E i \in Expired : (\A j \in Expired : i <= j) /\ Service(i,TRUE)
       ELSE IF builder # 0 THEN Service(builder,TRUE)
            ELSE UNCHANGED <<polls,held,builder>>

\* Any authenticated user can continue the current cursor or finalize
\* an expired open proposal. Only KeeperSpec assumes these calls.
Assist ==
    /\ Helpers /\ UNCHANGED <<due,trapAt>>
    /\ \E i \in Expired \cup Building, returns \in BOOLEAN : Service(i,returns)

Next == Tick \/ Wake \/ Trap \/ Assist \/ (\E i \in Ids : Submit(i))
ClockOnly == Init /\ [][Next]_vars /\ WF_vars(Tick)
Spec == ClockOnly /\ WF_vars(Wake)
KeeperSpec == Spec /\ WF_vars(Assist)

SlotsMatch ==
    /\ held = Active /\ Cardinality(held) <= Slots
    /\ Building = (IF builder = 0 THEN {} ELSE {builder})
    /\ \A i \in Ids : (i \in Building) <=> (polls[i].pages \in 1..Pages)

\* Require an actual terminal result, released fee hold and builder.
\* Returning capacity does not promise that any particular new submission
\* wins a race, nor does it reclaim retained ballot or journal capacity.
Released ==
    /\ \A i \in Ids : (i \in Active) ~>
          (polls[i].stage \in {"Cancelled","Decided"} /\ i \notin held /\ builder # i)
    /\ (Cardinality(held) = Slots) ~> (Cardinality(held) < Slots)
Published == \A i \in Ids : (i \in Building) ~> (i \in Open)

NeverRecovered == trapAt \notin Open
NeverPressure == ~(Expired # {} /\ builder # 0 /\ polls[builder].pages = 1)
NeverReuse == ~(polls[1].stage = "Decided" /\ 2 \in Open /\ 3 \in Building)
NeverCancelled == ~(\E i \in Ids : polls[i].stage = "Cancelled")
NeverTwoOpen == Cardinality(Open) # Slots
=============================================================================
