--------------------------- MODULE RegistryPages ---------------------------
EXTENDS Naturals
CONSTANT Bug
VARIABLES offered, previous, retained, visible, phase, resumed
vars == <<offered,previous,retained,visible,phase,resumed>>

\* One stable ordered registry listing per refresh. Routes and full key
\* consistency are checked separately in RouteBudget. Here all new keys
\* extend a known prefix. 33 represents at least one entry on page two.
Maximum == 32
Page(n) == IF n > Maximum THEN Maximum ELSE n
\* Conservative per-entry envelopes for the pinned V4 Entry shape.
\* Allocation is a traversal budget, not the number of encoded bytes.
Budget == IF Bug = "OldBudget" THEN 128 * 1024 ELSE 256 * 1024
Fits(n) ==
    /\ 16 + n * 256 <= 16 * 1024
    /\ 16 + n * 128 <= 8192
    /\ 16 * 1024 + 960 + n * 6704 <= Budget

Init ==
    /\ offered \in 0..33
    /\ previous \in {0,18,32}
    /\ retained = previous /\ visible = previous
    /\ phase = "Reading" /\ resumed = FALSE
Read ==
    /\ phase = "Reading"
    /\ phase' = IF Fits(Page(offered)) THEN "Decoded" ELSE "Rejected"
    /\ UNCHANGED <<offered,previous,retained,visible,resumed>>
Probe ==
    /\ phase = "Decoded"
    /\ IF offered > Maximum /\ Bug # "IgnoreTail"
       THEN /\ phase' = "Rejected"
            /\ UNCHANGED <<visible,retained>>
       ELSE /\ phase' = "Ready"
            /\ visible' = Page(offered)
            /\ retained' = IF retained > Page(offered) THEN retained ELSE Page(offered)
    /\ UNCHANGED <<offered,previous,resumed>>
Retry ==
    /\ phase = "Rejected" /\ ~resumed
    /\ offered' = Maximum /\ resumed' = TRUE /\ phase' = "Reading"
    /\ UNCHANGED <<previous,retained,visible>>
Next == Read \/ Probe \/ Retry \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
CompletePage ==
    /\ visible <= retained /\ retained <= Maximum /\ retained >= previous
    /\ (phase = "Rejected" => offered > Maximum /\ visible = previous /\ retained = previous)
    /\ (phase = "Ready" => offered <= Maximum /\ visible = offered)
NeverNineteen == ~(phase = "Ready" /\ offered = 19 /\ previous = 18)
NeverThirtyTwo == ~(phase = "Ready" /\ offered = Maximum /\ ~resumed)
NeverExtra == ~(phase = "Rejected" /\ offered = 33 /\ previous = 32)
NeverRestored == ~(phase = "Ready" /\ resumed /\ visible = Maximum)
NeverEmpty == ~(phase = "Ready" /\ visible = 0 /\ retained = Maximum)
=============================================================================
