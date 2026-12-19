--------------------------- MODULE IndexPage --------------------------------
EXTENDS Naturals, FiniteSets, ICRules
CONSTANT Fault
VARIABLES base, sub, size, seen, cursor, inserted, state, bad
vars == <<base,sub,size,seen,cursor,inserted,state,bad>>
Init == /\ base \in SUBSET (0..3) /\ sub \in BOOLEAN /\ size \in 1..2
        /\ seen={} /\ cursor=5 /\ inserted=FALSE /\ state="Start" /\ bad=FALSE
Prior(a,b) == IF sub THEN a<b ELSE a>b
Page(s) == {x \in s: Cardinality({y \in s: Prior(y,x)})<size}
Read ==
  /\ state \in {"Start","More"}
  /\ LET all == IF inserted THEN base \cup {4} ELSE base
         valid(x) == IF cursor=5 THEN TRUE
                     ELSE IF Fault="Restart" THEN TRUE
                     ELSE IF sub THEN x>cursor \/ (Fault="Sub" /\ x=cursor)
                     ELSE x<cursor \/ (Fault="Inclusive" /\ x=cursor)
         source == {x \in all: valid(x) /\ (x#0 \/ Fault#"Zero")}
         actual == IF Fault="Insert" /\ inserted THEN Page(all)
                   ELSE IF Fault="Ascending" /\ ~sub THEN
                      {x \in source: Cardinality({y \in source:y<x})<size}
                   ELSE Page(source)
         last == IF actual={} THEN 5 ELSE CHOOSE x \in actual: \A y \in actual: ~Prior(x,y)
         updated == IF Fault="Skip" /\ ~sub /\ last>0 THEN last-1
                    ELSE IF Fault="Cursor" /\ sub /\ last<4 THEN last+1 ELSE last
     IN /\ seen'=seen \cup actual
        /\ cursor'=updated
        /\ state'=IF Cardinality(actual)<size THEN "Done" ELSE "More"
        /\ bad'=((actual#Page(base \ seen)) \/ (actual#{} /\ last#updated))
  /\ UNCHANGED <<base,sub,size,inserted>>
Append == /\ state="More" /\ ~sub /\ inserted=FALSE /\ inserted'=TRUE
          /\ UNCHANGED <<base,sub,size,seen,cursor,state,bad>>
Next == Read \/ Append \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
IndexPageSafe == ~bad /\ seen \subseteq base /\ (state="Done" => seen=base)
NeverEmpty == ~(state="Done" /\ base={})
NeverZero == ~(state="Done" /\ 0 \in seen)
NeverGap == ~(state="Done" /\ base={0,3} /\ ~sub /\ size=1)
NeverAdded == ~(state="Done" /\ inserted)
NeverMaximum == ~(state="Done" /\ sub /\ 3 \in seen)
NeverMany == ~(state="Done" /\ seen=0..3 /\ size=2)
=============================================================================
