--------------------------- MODULE RollDeadline ---------------------------
EXTENDS ICRules, ICClock
CONSTANT LateScan, KeepFee
VARIABLES clock, polls, builder, held, reserved, written, event
vars == <<clock, polls, builder, held, reserved, written, event>>

\* One eligible proposer can immediately replace a cancelled motion. Two
\* pages, no followers, equal power. End this projection at publication.
Day == 86400
High == 129
Page == 128
Quota == High + 2
Ids == 1..2
t == Now(clock, "governance")
Empty == [status |-> "Absent", created |-> 0, cursor |-> 0, lastScan |-> 0,
          opened |-> 0, decided |-> 0, yes |-> 0, visible |-> 0]
Init ==
    /\ clock = Start({"governance"},1) /\ polls = [i \in Ids |-> Empty]
    /\ builder = 0 /\ held = 0 /\ reserved = 0 /\ written = 0
    /\ event = "Initial"

Submit(i) ==
    /\ polls[i].status = "Absent" /\ builder = 0 /\ held = 0
    /\ i = 1 \/ polls[1].status = "Cancelled"
    /\ polls' = [polls EXCEPT ![i].status = "Building", ![i].created = t]
    /\ builder' = i /\ held' = 1 /\ reserved' = reserved + Quota
    /\ written' = written + 1 /\ event' = "Submit" /\ UNCHANGED clock

Tick ==
    /\ builder # 0
    /\ \E age \in {Day-1, Day, Day+1} :
         /\ t < polls[builder].created + age
         /\ clock' = Advance(clock,"governance",polls[builder].created + age)
    /\ event' = "Tick"
    /\ UNCHANGED <<polls,builder,held,reserved,written>>

Refuse(reason) ==
    /\ event' = reason
    /\ UNCHANGED <<clock,polls,builder,held,reserved,written>>

\* A member continuation and a timer consume the same cursor. A cancelled
\* continuation returns a business error *after* the scan record commits.
Scan(i,cursor) ==
    LET p == polls[i]
        age == t - p.created
        expired == IF LateScan THEN age > Day ELSE age >= Day
        last == cursor = Page
        result == IF expired
                  THEN [p EXCEPT !.status = "Cancelled", !.decided = t]
                  ELSE IF last
                  THEN [p EXCEPT !.cursor = High, !.status = "Open", !.lastScan = t,
                                 !.opened = t, !.yes = 1, !.visible = High]
                  ELSE [p EXCEPT !.cursor = Page, !.lastScan = t]
    IN IF i # builder \/ p.status # "Building" \/ p.cursor # cursor
       THEN Refuse(IF builder = 2 /\ i = 1 /\ cursor = polls[2].cursor
                   THEN "PriorBuilder" ELSE IF builder = i THEN "WrongCursor" ELSE "Stale")
       ELSE \E returns \in BOOLEAN :
         /\ UNCHANGED clock
         /\ polls' = Commit(polls,[polls EXCEPT ![i] = result],returns,TRUE)
         /\ builder' = Commit(builder,IF expired \/ last THEN 0 ELSE i,returns,TRUE)
         /\ held' = Commit(held,IF expired /\ ~KeepFee THEN 0 ELSE held,returns,TRUE)
         /\ reserved' = Commit(reserved,IF expired THEN 0 ELSE reserved-1,returns,TRUE)
         /\ written' = Commit(written,written+1,returns,TRUE)
         /\ event' = IF ~returns THEN "Trap" ELSE IF expired THEN "Cancelled"
                      ELSE IF last THEN "Published" ELSE "Page"

Next ==
    \/ Tick
    \/ \E i \in Ids :
          \/ Submit(i)
          \/ \E cursor \in {0,Page} : Scan(i,cursor)
          \/ /\ polls[i].status \in {"Building","Cancelled"}
             /\ Refuse(IF polls[i].status = "Cancelled" THEN "NoVote" ELSE "NoRoll")
    \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars

\* Recompute obligations from retained proposal rows, independently of
\* the deltas in each scan. A timeout cannot publish even the first page.
Pages(p) == CASE p.cursor = 0 -> 0 [] p.cursor = Page -> 1 [] OTHER -> 2
Pending(p) == p.status \in {"Building","Open"}
Fee(p) == IF Pending(p) THEN 1 ELSE 0
Due(p) == IF Pending(p) THEN Quota - Pages(p) ELSE 0
Records(p) == IF p.status = "Absent" THEN 0
              ELSE 1 + Pages(p) + (IF p.status = "Cancelled" THEN 1 ELSE 0)
CutoffSafe ==
    /\ held = Fee(polls[1]) + Fee(polls[2])
    /\ reserved = Due(polls[1]) + Due(polls[2])
    /\ written = Records(polls[1]) + Records(polls[2])
    /\ \A i \in Ids :
         LET p == polls[i] IN
         /\ (builder = i <=> p.status = "Building")
         /\ (p.cursor # 0 => p.created <= p.lastScan /\ p.lastScan < p.created + Day)
         /\ (p.status = "Cancelled" => p.decided >= p.created + Day)
         /\ IF p.status = "Open"
            THEN p.cursor = High /\ p.visible = High /\ p.yes = 1 /\ p.opened = p.lastScan
            ELSE p.cursor < High /\ p.visible = 0 /\ p.yes = 0 /\ p.opened = 0

NeverExactCancel == ~(event = "Cancelled" /\ polls[1].cursor = Page
                       /\ polls[1].decided = polls[1].created + Day /\ held = 0)
NeverLastSecond == ~(event = "Published" /\ polls[2].opened = polls[2].created + Day - 1)
NeverPriorBuilder == ~(event = "PriorBuilder" /\ polls[1].cursor = Page /\ polls[2].cursor = Page)
NeverStaleCursor == ~(event = "WrongCursor" /\ builder = 1 /\ polls[1].cursor = Page /\ t = 1 + Day)
NeverLateTrap == ~(event = "Trap" /\ builder = 1 /\ polls[1].cursor = Page /\ t > 1 + Day)
NeverHiddenVote == ~(event = "NoVote" /\ polls[1].status = "Cancelled" /\ polls[1].cursor = Page)
=============================================================================
