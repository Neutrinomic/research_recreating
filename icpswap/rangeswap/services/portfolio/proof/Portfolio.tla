---------------------------- MODULE Portfolio ----------------------------
EXTENDS Naturals, FiniteSets
CONSTANT Bug
VARIABLES pc, version, base, slot, seen, failed, revoked, published
vars == <<pc,version,base,slot,seen,failed,revoked,published>>
\* Four owner reads over active, retiring and retired phases. The first
\* active page may have no matches but has a continuation. A registry
\* change can retire pool 2, moving it across phase boundaries.
Page(v,i) == CASE i=1 -> {}
              [] i=2 -> IF v=0 THEN {2} ELSE {}
              [] i=3 -> {3}
              [] OTHER -> IF v=0 THEN {4} ELSE {2,4}
Init ==
    /\ pc="begin" /\ version=0 /\ base=0 /\ slot=1 /\ seen={}
    /\ failed=FALSE /\ revoked=FALSE /\ published=FALSE
Begin ==
    /\ pc="begin" /\ base'=version /\ pc'="scan"
    /\ UNCHANGED <<version,slot,seen,failed,revoked,published>>
Move ==
    /\ pc # "done" /\ version=0 /\ version'=1
    /\ UNCHANGED <<pc,base,slot,seen,failed,revoked,published>>
Revoke ==
    /\ pc # "done" /\ ~revoked /\ revoked'=TRUE
    /\ UNCHANGED <<pc,version,base,slot,seen,failed,published>>
Read ==
    /\ pc="scan" /\ seen'=seen \cup Page(version,slot)
    /\ slot'=slot+1
    /\ pc'=IF slot=4 \/ (Bug="empty" /\ Page(version,slot)={})
           THEN "finish" ELSE "scan"
    /\ UNCHANGED <<version,base,failed,revoked,published>>
Fail ==
    /\ pc="scan" /\ failed'=TRUE /\ pc'="finish"
    /\ UNCHANGED <<version,base,slot,seen,revoked,published>>
Finish ==
    /\ pc="finish" /\ pc'="done"
    /\ published'=((base=version \/ Bug="drift") /\ (~failed \/ Bug="failure")
                   /\ (~revoked \/ Bug="owner"))
    /\ UNCHANGED <<version,base,slot,seen,failed,revoked>>
Next == Begin \/ Move \/ Revoke \/ Read \/ Fail \/ Finish \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
CompletePortfolio ==
    /\ (published => pc="done" /\ base=version /\ seen={2,3,4}
                     /\ slot=5 /\ ~failed /\ ~revoked)
    /\ (pc="done" /\ base=version /\ ~failed /\ ~revoked => published)
NeverFull == ~(published /\ base=0)
NeverNew == ~(published /\ base=1)
NeverMoved == ~(pc="done" /\ slot=5 /\ base # version /\ ~failed /\ ~revoked)
NeverFailed == ~(pc="done" /\ slot=4 /\ failed /\ ~revoked)
NeverRevoked == ~(pc="done" /\ slot=5 /\ revoked /\ ~failed)
=============================================================================
