--------------------------- MODULE RecoveryLookup ---------------------------
EXTENDS Naturals
IC == INSTANCE ICRules
CONSTANT TrustCache
VARIABLES retired, latest, owner, revision, request, reported, retry
vars == <<retired, latest, owner, revision, request, reported, retry>>
\* The cache still lists generation 1 and its original owner as active.
\* A replacement can use the same pair while the prior LP still needs an exit.
None == [path |-> 0, pool |-> 0, version |-> 0, holder |-> 0, closed |-> FALSE]
Live(path) ==
    LET selected == IF path=1 THEN latest ELSE 1
    IN [path |-> path, pool |-> selected, version |-> revision,
        holder |-> IF selected=1 THEN owner ELSE 0, closed |-> selected=1 /\ retired]
Hint(path) == [path |-> path, pool |-> 1, version |-> 1, holder |-> 1, closed |-> FALSE]
Init ==
    /\ retired = FALSE /\ latest = 1 /\ owner = 1 /\ revision = 1
    /\ request = None /\ reported = None /\ retry = FALSE
Transfer ==
    /\ owner = 1 /\ ~retired /\ owner' = 2 /\ revision' = revision+1
    /\ UNCHANGED <<retired, latest, request, reported, retry>>
Retire ==
    /\ ~retired /\ retired' = TRUE /\ revision' = revision+1
    /\ UNCHANGED <<owner, latest, request, reported, retry>>
Replace ==
    /\ retired /\ latest = 1 /\ latest' = 2
    /\ UNCHANGED <<owner, revision, retired, request, reported, retry>>
Begin ==
    /\ request = None
    /\ \E path \in 1..2: request' = IF TrustCache THEN Hint(path) ELSE Live(path)
    /\ UNCHANGED <<owner, revision, retired, latest, reported, retry>>
Finish ==
    /\ request # None
    /\ \E delivered \in BOOLEAN :
        LET ok == (request = Live(request.path) \/ TrustCache)
        IN /\ reported' = IC!Commit(None,request,delivered,ok)
           /\ retry' = (retry \/ ~delivered \/ ~ok)
    /\ request' = None
    /\ UNCHANGED <<owner, revision, retired, latest>>
Next == /\ reported=None /\ (Transfer \/ Retire \/ Replace \/ Begin \/ Finish)
Spec == Init /\ [][Next \/ UNCHANGED vars]_vars
Authoritative == reported=None \/ reported=Live(reported.path)
NeverHolding == ~(reported.holder=1 /\ ~reported.closed)
NeverTransferred == ~(reported.holder=2 /\ ~reported.closed)
NeverReplaced == ~(reported.path=1 /\ reported.pool=2 /\ reported.holder=0)
NeverRetired == ~(latest=2 /\ reported.path=2 /\ reported.closed /\ reported.holder=2)
NeverRetry == ~(retry /\ reported # None)
=====================================================================
