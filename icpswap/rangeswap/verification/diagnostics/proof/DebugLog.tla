------------------------------ MODULE DebugLog ------------------------------
EXTENDS Naturals, Sequences
CONSTANT Bug
VARIABLES revision, auth, cursor, seen, outcome
vars == <<revision, auth, cursor, seen, outcome>>
Init ==
    /\ revision = 4 /\ auth = TRUE /\ cursor = 0 /\ seen = <<>> /\ outcome = "Idle"
First ==
    /\ cursor = 0 /\ auth
    /\ cursor' = 2 /\ seen' = <<2,3>> /\ outcome' = "Page"
    /\ UNCHANGED <<revision, auth>>
Change ==
    /\ cursor = 2 /\ revision = 4 /\ revision' = 5
    /\ UNCHANGED <<cursor, auth, seen, outcome>>
Revoke ==
    /\ cursor = 2 /\ auth /\ auth' = FALSE
    /\ UNCHANGED <<cursor,revision,seen,outcome>>
Continue ==
    /\ cursor = 2
    /\ LET allowed == (auth \/ Bug = "SkipAuth") /\ (revision = 4 \/ Bug = "SkipPin")
       IN /\ seen' = IF allowed THEN Append(seen, IF Bug = "Repeat" THEN 3 ELSE revision) ELSE seen
          /\ outcome' = IF allowed THEN "End" ELSE "Rejected"
    /\ cursor' = 3
    /\ UNCHANGED <<revision, auth>>
Done == /\ cursor = 3 /\ UNCHANGED vars
Spec == Init /\ [][First \/ Change \/ Revoke \/ Continue \/ Done]_vars
SafeDebugLog ==
    /\ Len(seen) <= 3
    /\ (outcome = "End" => auth /\ revision = 4 /\ seen = <<2,3,4>>)
    /\ (outcome = "Rejected" => seen = <<2,3>> /\ (~auth \/ revision # 4))
NeverComplete == outcome # "End"
NeverRevoked == ~(outcome = "Rejected" /\ ~auth /\ revision = 4)
NeverStale == ~(outcome = "Rejected" /\ auth /\ revision = 5)
==============================================================================
