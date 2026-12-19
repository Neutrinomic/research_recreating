------------------------------ MODULE Compact ------------------------------
EXTENDS ICRules, Naturals
CONSTANT Fault
\* Two successive motions, four permanent seats, two seats per page.
\* Seat 4 can gain eligibility, seat 3 can unfollow 2, or both. Preserve
\* the affected slots on first edit, even before a page has been scanned.
VARIABLES poll, cursor, live, snapshots, pages, voted, event
vars == <<poll, cursor, live, snapshots, pages, voted, event>>
Seats == 1..4
Polls == 1..2
Page(i) == (i-1) \div 2
Offset(i) == (i-1) % 2
Absent == [saved |-> FALSE, power |-> 0, target |-> 0, follower |-> 0, vote |-> 0]
Empty == [p \in Polls |-> [k \in 0..1 |-> [n \in 0..1 |-> Absent]]]
Cell(m,p,i) == m[p][Page(i)][Offset(i)]
Put(m,p,i,c) ==
    LET key == IF Fault = "Alias" THEN 1 ELSE p
    IN [m EXCEPT ![key][Page(i)][Offset(i)] = c]

Image(s,i) ==
    [saved |-> TRUE, power |-> IF i = 4 /\ ~s.eligible THEN 0 ELSE i,
     target |-> IF i = 3 /\ s.follows THEN 2 ELSE 0,
     follower |-> IF i = 2 /\ s.follows THEN 3 ELSE 0,
     vote |-> 0]
\* The first preimage takes precedence over current eligibility and edges.
Save(m,i,scanning) ==
    LET old == Cell(m,poll,i)
        fresh == Image(live,i)
        found == old.saved /\ ~(Fault = "Zero" /\ old.power = 0)
    IN IF i <= cursor \/ found \/ (scanning /\ fresh.power = 0)
       THEN m ELSE Put(m,poll,i,fresh)
Init ==
    /\ poll = 1 /\ cursor = 0 /\ pages = Empty
    /\ live = [eligible |-> FALSE, follows |-> TRUE]
    /\ snapshots = [p \in Polls |-> live]
    /\ voted = {} /\ event = "Submitted"

Join ==
    /\ ~live.eligible
    /\ pages' = Save(pages,4,FALSE)
    /\ live' = [live EXCEPT !.eligible = TRUE] /\ event' = "Eligible"
    /\ UNCHANGED <<poll,cursor,snapshots,voted>>

Unfollow ==
    /\ live.follows
    /\ pages' = Save(Save(pages,2,FALSE),3,FALSE)
    /\ live' = [live EXCEPT !.follows = FALSE] /\ event' = "Unfollow"
    /\ UNCHANGED <<poll,cursor,snapshots,voted>>

Mark(m,i,side) == Put(m,poll,i,[Cell(m,poll,i) EXCEPT !.vote = side])
Scan ==
    /\ cursor < 4
    /\ LET next == Save(Save(pages,cursor+1,TRUE),cursor+2,TRUE)
           published == IF cursor = 2 THEN Mark(next,1,1) ELSE next
       IN \E ok \in BOOLEAN :
          /\ pages' = Commit(pages,published,ok,TRUE)
          /\ cursor' = Commit(cursor,cursor+2,ok,TRUE)
          /\ event' = IF ok THEN "Scan" ELSE "Trap"
    /\ UNCHANGED <<poll,live,snapshots,voted>>

Vote ==
    /\ cursor = 4
    /\ LET direct == Mark(pages,2,2)
           copy == IF Fault = "Live" THEN live.follows
                   ELSE Cell(pages,poll,2).follower = 3 /\ Cell(pages,poll,3).target = 2
       IN IF poll \in voted
          THEN /\ event' = "Duplicate" /\ UNCHANGED <<pages,voted>>
          ELSE /\ pages' = IF copy THEN Mark(direct,3,2) ELSE direct
               /\ voted' = voted \cup {poll} /\ event' = "Voted"
    /\ UNCHANGED <<poll,cursor,live,snapshots>>

Another ==
    /\ poll = 1 /\ poll \in voted
    /\ poll' = 2 /\ cursor' = 0
    /\ snapshots' = [snapshots EXCEPT ![2] = live]
    /\ event' = "Submitted" /\ UNCHANGED <<live,pages,voted>>
Next == Join \/ Unfollow \/ Scan \/ Vote \/ Another
Spec == Init /\ [][Next]_vars

\* Independent oracle from submission. Compare every retained seat including
\* historical votes after a newer proposal has reused the same page number.
Scanned(p) == IF p < poll THEN 4 ELSE cursor
Expected(p,i) ==
    LET side == IF i = 1 /\ Scanned(p) = 4 THEN 1
                ELSE IF p \in voted /\ (i = 2 \/ (i = 3 /\ snapshots[p].follows))
                     THEN 2 ELSE 0
    IN [Image(snapshots[p],i) EXCEPT !.vote = side]
CompactSafe ==
    \A p \in 1..poll, i \in Seats :
        LET cell == Cell(pages,p,i)
            want == Expected(p,i)
        IN IF cell.saved THEN cell = want
           ELSE IF i <= Scanned(p) THEN want.power = 0 ELSE want = Image(live,i)
NeverZero == ~(event = "Eligible" /\ cursor = 2 /\ Cell(pages,poll,4).saved
               /\ Cell(pages,poll,4).power = 0 /\ ~Cell(pages,poll,3).saved)
NeverAbsent == ~(event = "Scan" /\ cursor = 4 /\ ~Cell(pages,poll,4).saved)
NeverFrozen == ~(~live.follows /\ event = "Voted" /\ Cell(pages,poll,3).vote = 2)
NeverHistorical == ~(event = "Voted" /\ poll = 2 /\ Cell(pages,1,3).vote = 2
                      /\ Cell(pages,2,3).vote = 0 /\ Cell(pages,2,4).power = 4)
NeverTrap == ~(event = "Trap" /\ cursor = 2 /\ Cell(pages,poll,4).saved)
NeverDuplicate == ~(event = "Duplicate" /\ poll = 2)
=============================================================================
