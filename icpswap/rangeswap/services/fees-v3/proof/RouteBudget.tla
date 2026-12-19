------------------------------ MODULE RouteBudget ------------------------------
EXTENDS Naturals, FiniteSets
CONSTANT Bug
VARIABLES known, listed, offered, status, exit, converted, retried
vars == <<known,listed,offered,status,exit,converted,retried>>
Init ==
    /\ known \in {{1},{1,2}}
    /\ listed = {1}
    /\ offered \in SUBSET {1,2,3}
    /\ status = "Reading" /\ exit = FALSE /\ converted = FALSE /\ retried = FALSE
Refresh ==
    /\ status = "Reading"
    /\ IF Cardinality(known \cup offered) <= 2
       THEN /\ status' = "Ready"
            /\ known' = known \cup offered
            /\ listed' = offered
       ELSE /\ status' = "Full"
            /\ known' = known
            /\ listed' = IF Bug THEN offered \cap known ELSE listed
    /\ UNCHANGED <<offered,exit,converted,retried>>
Retry ==
    /\ status = "Full"
    /\ offered' = {1} /\ retried' = TRUE
    /\ status' = "Reading"
    /\ UNCHANGED <<known,listed,exit,converted>>
Withdraw ==
    /\ status # "Reading" /\ ~exit /\ 1 \in known
    /\ exit' = TRUE
    /\ UNCHANGED <<known,listed,offered,status,converted,retried>>
Convert ==
    /\ status = "Ready" /\ 1 \in listed /\ ~converted
    /\ converted' = TRUE
    /\ UNCHANGED <<known,listed,offered,status,exit,retried>>
Next == Refresh \/ Retry \/ Withdraw \/ Convert \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
SafeRoutes ==
    /\ 1 \in known /\ listed \subseteq known /\ Cardinality(known) <= 2
    /\ (status = "Full" => listed = {1} /\ ~converted /\ Cardinality(known \cup offered) > 2)
    /\ (status = "Ready" => listed = offered)
    /\ (converted => 1 \in offered /\ status = "Ready")
NeverOverflow == ~(status = "Full" /\ exit /\ 1 \notin offered)
NeverFull == ~(status = "Ready" /\ Cardinality(known) = 2 /\ converted)
NeverRecovery == ~(retried /\ status = "Ready" /\ offered = {1} /\ exit /\ converted)
NeverRetired == ~(status = "Ready" /\ listed = {} /\ exit)
=============================================================================
