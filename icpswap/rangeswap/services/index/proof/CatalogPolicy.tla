--------------------------- MODULE CatalogPolicy ---------------------------
EXTENDS Naturals, Sequences
IC == INSTANCE ICRules
CONSTANT SkipRevision
VARIABLES members, journal, ticket, applied, rejected, stopped, replay, bad
vars == <<members, journal, ticket, applied, rejected, stopped, replay, bad>>
Version == Len(journal)
Controller == 1
Operator == 2
Guest == 3
None == [who |-> 0, stamp |-> 0, job |-> 0]
Allowed(who,job) == who = Controller \/ (who \in members /\ job \in {1,2})
Init ==
    /\ members={} /\ journal = <<>> /\ ticket=None
    /\ applied=0 /\ rejected=FALSE /\ stopped=0 /\ replay=FALSE /\ bad=FALSE
\* Only the controller may replace the list. An explicit empty list revokes.
Set ==
    /\ Version < 3
    /\ \E who \in {Controller,Operator,Guest}, expected \in 0..Version, ok \in BOOLEAN :
        LET next == IF members={} THEN {Operator} ELSE {}
            entry == [actor |-> who, prior |-> expected, grant |-> next]
            accepted == who=Controller /\ expected=Version
        IN /\ members'=IC!Commit(members,next,ok /\ accepted,TRUE)
           /\ journal'=IC!Commit(journal,Append(journal,entry),ok /\ accepted,TRUE)
           /\ replay'=(replay \/ (who=Controller /\ expected<Version /\ ok))
           /\ rejected'=(rejected \/ (who#Controller /\ ok))
    /\ UNCHANGED <<ticket,applied,stopped,bad>>
Begin ==
    /\ ticket=None
    /\ \E who \in {Controller,Operator,Guest}, job \in 1..4 :
        IF Allowed(who,job) THEN
          /\ ticket'=[who |-> who, stamp |-> Version, job |-> job]
          /\ rejected'=rejected
        ELSE /\ rejected'=TRUE /\ ticket'=None
    /\ UNCHANGED <<members,journal,applied,stopped,replay,bad>>
Callback ==
    /\ ticket # None
    /\ LET admitted == Allowed(ticket.who,ticket.job)
           fresh == Version=ticket.stamp
           commit == admitted /\ (fresh \/ (SkipRevision /\ ticket.who=Operator))
       IN /\ bad'=(bad \/ (commit /\ ~fresh))
          /\ stopped'=IF ~commit /\ ticket.who=Operator /\ ticket.stamp=1
                       THEN Version ELSE stopped
          /\ applied'=IF commit /\ ticket.who=Operator THEN ticket.job ELSE applied
    /\ ticket'=None
    /\ UNCHANGED <<members,journal,rejected,replay>>
Next == Set \/ Begin \/ Callback
Spec == Init /\ [][Next]_vars
Scoped ==
    /\ ~bad /\ applied \in 0..2
    /\ members=(IF Version=0 THEN {} ELSE journal[Version].grant)
    /\ \A i \in 1..Version :
        journal[i].prior=i-1 /\ journal[i].actor=Controller
NeverRefresh == applied # 1
NeverIngest == applied # 2
NeverRefused == ~rejected
NeverRevoked == stopped # 2
NeverReadded == stopped # 3
NeverReplay == ~(replay /\ Version=2 /\ members={})
=====================================================================
