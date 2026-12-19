--------------------------- MODULE RightsLife ---------------------------
EXTENDS Naturals, FiniteSets, ICRules
CONSTANT Fault
VARIABLES phase,parent,child,held,written,version,cutoff,original,saved,failed,event,bad
vars == <<phase,parent,child,held,written,version,cutoff,original,saved,failed,event,bad>>
Init == /\ phase="Open" /\ parent={1,2} /\ child={} /\ held=2 /\ written \in {0,4}
        /\ version=1 /\ cutoff=0 /\ original={} /\ saved=0 /\ failed=FALSE
        /\ event="Init" /\ bad=FALSE
Start(t) ==
    /\ phase="Open"
    /\ LET extra == IF t="Split" THEN Cardinality(parent) ELSE 0
       IN /\ written+held+2+extra<=10
          /\ phase'=t /\ original'=parent /\ saved'=extra
          /\ held'=held+1+(IF Fault="NoHold" THEN 0 ELSE extra)
          /\ child'=IF Fault="Early" /\ t="Split" THEN parent ELSE child
    /\ written'=written+1 /\ event'="Reserve"
    /\ UNCHANGED <<parent,version,cutoff,failed,bad>>
Remove(p) ==
    /\ p \in parent /\ (Fault#"Block" \/ written+held<10)
    /\ parent'=parent \ {p} /\ written'=written+1 /\ held'=held-1
    /\ version'=version+1 /\ event'="Removed"
    /\ UNCHANGED <<child,original,saved,phase,failed,cutoff,bad>>
Settle(loss) ==
    /\ phase \in {"Split","Full","Fee","Partial"}
    /\ LET full == phase="Full" /\ ~loss
           clear == (full /\ Fault#"Skip") \/ (Fault="Partial" /\ phase="Partial")
           inherit == IF phase="Split" /\ ~loss THEN parent ELSE {}
           born == IF phase="Split" /\ Fault="Copy" /\ ~loss THEN original ELSE inherit
           charge == IF Fault="Release" THEN 0 ELSE Cardinality(born)
           spent == IF Fault="Leak" THEN 0 ELSE saved
       IN /\ child'=born /\ parent'=IF clear THEN {} ELSE parent
          /\ held'=held-1-spent+charge-(IF clear THEN Cardinality(parent) ELSE 0)
          /\ version'=version+(IF full THEN 1 ELSE 0)
          /\ cutoff'=IF full THEN 1 ELSE 0
          /\ phase'=IF full THEN "Empty" ELSE "Settled"
          /\ bad'=(clear#full \/ inherit#born)
          /\ event'=phase
    /\ failed'=loss /\ written'=written+1 /\ saved'=0 /\ UNCHANGED original
Restake == /\ phase="Empty" /\ phase'="Again" /\ event'="Rejoin"
           /\ cutoff'=IF Fault="Restake" THEN 0 ELSE cutoff
           /\ UNCHANGED <<parent,child,original,version,saved,held,written,bad,failed>>
Other == /\ written+held<10 /\ written'=10-held /\ event'="Limit"
         /\ UNCHANGED <<phase,parent,child,held,version,cutoff,original,saved,bad,failed>>
Next == (\E t \in {"Split","Full","Fee","Partial"}: Start(t)) \/ (\E p \in parent: Remove(p))
        \/ (\E b \in BOOLEAN: Settle(b)) \/ Restake \/ Other \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
RightsLifeSafe ==
  /\ ~bad /\ written+held<=10
  /\ held=Cardinality(parent)+Cardinality(child)+saved+(IF phase \in {"Split","Full","Fee","Partial"} THEN 1 ELSE 0)
  /\ (phase \in {"Empty","Again"} => parent={} /\ version>1 /\ cutoff=1)
  /\ (parent#{} => ENABLED (\E p \in parent: Remove(p)))
NeverChild == ~(event="Split" /\ Cardinality(child)=2)
NeverSubset == ~(event="Split" /\ Cardinality(original)=2 /\ Cardinality(child)=1)
NeverFailed == ~(event="Split" /\ failed /\ child={})
NeverPartial == ~(event="Partial" /\ ~failed /\ parent#{})
NeverFee == ~(event="Fee" /\ parent#{})
NeverRestake == phase#"Again"
NeverDeclined == ~(event="Full" /\ failed /\ parent#{})
NeverRevoke == ~(event="Removed" /\ phase="Split" /\ held+written=10)
NeverLimit == ~(event="Removed" /\ parent={} /\ written=10)
=============================================================================
