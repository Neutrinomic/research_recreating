--------------------------- MODULE Snapshot ---------------------------
EXTENDS Naturals, Sequences
CONSTANT Bug
VARIABLES pc, version, base, n, rows, visible, good, fresh, late, fault
vars == <<pc,version,base,n,rows,visible,good,fresh,late,fault>>
\* Two rows per page and two full pages, plus an overflow probe.
\* A revision can replace the listing. Never splice old and new pages.
Page == 2
Limit == 4
Old == <<100>>
Listing(v) == [i \in 1..n |-> 10*v + i]
Init ==
    /\ n \in 0..5 /\ version = 0 /\ base = 0
    /\ pc = "first" /\ rows = <<>> /\ visible = Old
    /\ good = TRUE /\ fresh = FALSE /\ late = FALSE /\ fault = FALSE
Replace ==
    /\ version = 0 /\ pc \in {"start","page","finish"}
    /\ version' = 1
    /\ UNCHANGED <<pc,base,n,rows,visible,good,fresh,late,fault>>
Cancel ==
    /\ ~late /\ pc \in {"first","start","page","finish"}
    /\ late' = TRUE
    /\ UNCHANGED <<pc,version,base,n,rows,visible,good,fresh,fault>>
First ==
    /\ pc = "first"
    /\ IF n < Page
       THEN /\ rows' = Listing(version) /\ pc' = "finish"
       ELSE /\ rows' = <<>> /\ pc' = "start"
    /\ UNCHANGED <<version,base,n,visible,good,fresh,late,fault>>
Start ==
    /\ pc = "start" /\ pc' = "page" /\ base' = version
    /\ UNCHANGED <<version,n,rows,visible,good,fresh,late,fault>>
Read ==
    LET end == Len(rows) + Page
        full == end <= n
        tail == Len(rows) = Limit
        actual == IF tail THEN rows ELSE rows \o SubSeq(Listing(version),Len(rows)+1,IF full THEN end ELSE n)
    IN /\ pc = "page"
       /\ pc' = IF tail \/ ~full \/ Bug = "prefix" THEN "finish" ELSE "page"
       /\ fault' = (tail /\ Len(rows) < n)
       /\ rows' = actual
       /\ UNCHANGED <<version,base,n,visible,good,fresh,late>>
BadRead ==
    /\ pc \in {"start","page"} /\ pc' = "finish" /\ fault' = TRUE
    /\ UNCHANGED <<version,base,n,rows,visible,good,fresh,late>>
Finish ==
    LET exact == n < Page \/ version = base
        accept == (exact \/ Bug = "revision")
               /\ (~late \/ Bug = "stale")
               /\ (~fault \/ Bug = "read")
    IN /\ pc = "finish" /\ pc' = "done"
       /\ visible' = IF accept THEN rows ELSE Old
       /\ fresh' = accept
       /\ good' = (~accept \/ (exact /\ ~fault /\ ~late /\ rows = Listing(base)))
       /\ UNCHANGED <<version,base,n,rows,late,fault>>
Next == Replace \/ Cancel \/ First \/ Start \/ Read \/ BadRead \/ Finish \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
SafeSnapshot ==
    /\ good /\ (fresh => Len(visible) <= Limit /\ pc = "done")
    /\ (~fresh => visible = Old)
    /\ (pc = "done" /\ ~late /\ ~fault /\ version = base => fresh)
NeverFull == ~(fresh /\ n = Limit)
NeverSmall == ~(fresh /\ n = 1)
NeverEmpty == ~(fresh /\ n = 0)
NeverInterrupted == ~(pc = "done" /\ ~fresh /\ ~fault /\ ~late /\ n = 4 /\ version # base)
NeverOver == ~(pc = "done" /\ ~fresh /\ n = 5 /\ Len(rows) = 4 /\ fault)
NeverLate == ~(pc = "done" /\ ~fresh /\ late /\ n = 3 /\ Len(rows) = 3)
NeverReplaced == ~(fresh /\ base = 1 /\ n = 4)
=============================================================================
