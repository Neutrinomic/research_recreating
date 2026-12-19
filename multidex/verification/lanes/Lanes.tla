------------------------------ MODULE Lanes ------------------------------
EXTENDS Integers, FiniteSets
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES live, resumed, drained
vars == <<live,resumed,drained>>

\* Six independent unresolved Alice pulls, two Bo USD exits, Alice's BTC
\* exit, two Bo BTC exits and one Bo BTC pull. Identities are immutable.
Seed == 1..6
Alice == Seed \cup {9}
USD == Seed \cup {7,8}
Pull == Seed \cup {12}
Count(S) == Cardinality(live \cap S)
Owner(i) == IF i \in Alice THEN Alice ELSE (1..12) \ Alice
Asset(i) == IF i \in USD THEN USD ELSE (1..12) \ USD
Can(i) ==
    /\ (Fault = "total" \/ Cardinality(live) < 8)
    /\ (Fault = "pull" \/ i \notin Pull \/ Cardinality(live) < 6)
    /\ (Fault = "owner" \/ Count(Owner(i)) < 6)
    /\ (Fault = "asset" \/ Count(Asset(i)) < 7)
RetryOK == Fault # "retry" \/ Can(1)
Init == live = 1..5 /\ resumed = FALSE /\ drained = FALSE
Dispatch(i) ==
    /\ i \notin live /\ Can(i)
    /\ live' = IC!Commit(live,live \cup {i},TRUE,TRUE)
    /\ UNCHANGED <<resumed,drained>>
Resume ==
    /\ 1 \in live /\ ~resumed /\ RetryOK
    /\ resumed' = TRUE /\ UNCHANGED <<live,drained>>
Post ==
    /\ resumed /\ ~drained /\ 1 \in live
    /\ live' = IC!Commit(live,live \ {1},TRUE,TRUE)
    /\ drained' = TRUE /\ UNCHANGED resumed
Next == (\E i \in 6..12 : Dispatch(i)) \/ Resume \/ Post \/ UNCHANGED vars

\* Count actual unresolved identities independently of the admission helper.
Isolation ==
    /\ Cardinality(live) <= 8
    /\ Cardinality(live \cap (1..8)) <= 7
    /\ Cardinality(live \cap (9..12)) <= 7
    /\ Cardinality(live \cap ((1..6) \cup {9})) <= 6
    /\ Cardinality(live \cap {7,8,10,11,12}) <= 6
    /\ Cardinality(live \cap ((1..6) \cup {12})) <= 6
    /\ (1 \in live /\ ~resumed => RetryOK)
    /\ (live = 1..7 => Can(10) /\ ~Can(8))
NeverOwnerBlocked == ~(live = Seed /\ ~Can(9) /\ Can(7))
NeverHealthyExit == ~(live = 1..7 /\ ~Can(8) /\ Can(10))
NeverFullRetry == ~(live = (1..7) \cup {10} /\ ~resumed /\ RetryOK /\ ~Can(11))
NeverDrain == ~(drained /\ live = (2..8) \cup {10})
==========================================================================
