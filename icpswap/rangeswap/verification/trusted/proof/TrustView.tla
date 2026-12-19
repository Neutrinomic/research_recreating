------------------------------ MODULE TrustView ------------------------------
EXTENDS Naturals, FiniteSets
CONSTANT Fault
VARIABLES slots, revision, expected, changes, paused, observed, accepted
vars == <<slots,revision,expected,changes,paused,observed,accepted>>

Ledgers == {"A","B","C"}
Choices == Ledgers \cup {"Anonymous","Pair","Self","Management","User"}
Callers == {"Guest","Denied","Admin","Controller"}
Index == 1..2
Active == {slots[i] : i \in Index} \ {"Anonymous"}
Vacant == {i \in Index : slots[i] = "Anonymous"}

Init ==
    /\ slots = [i \in Index |-> "Anonymous"]
    /\ expected = {} /\ revision = 0 /\ changes = 0
    /\ paused = FALSE /\ observed = FALSE /\ accepted = 0

\* The independent reference is the set of permitted changes. A full table
\* still permits removal. A no-op never invalidates a read generation.
ExpectedNext(c,l,add) ==
    IF c # "Controller" \/ paused \/ l \notin Ledgers THEN expected
    ELSE IF ~add THEN expected \ {l}
    ELSE IF Cardinality(expected) < 2 THEN expected \cup {l}
    ELSE expected
Set(c,l,add) ==
    /\ ~observed /\ changes < 4 /\ revision < 4
    /\ LET allowed == ~paused /\ (c = "Controller" \/ Fault = "Privilege") /\ l \in Ledgers
           insert == allowed /\ add /\ l \notin Active /\ Vacant # {}
           remove == allowed /\ ~add /\ l \in Active /\ Fault # "Retain"
           after == ExpectedNext(c,l,add)
       IN /\ slots' = IF insert THEN [slots EXCEPT ![CHOOSE i \in Vacant : TRUE] = l]
                      ELSE IF remove THEN [i \in Index |-> IF slots[i] = l THEN "Anonymous" ELSE slots[i]]
                      ELSE slots
          /\ revision' = IF slots' = slots THEN revision ELSE revision + 1
          /\ expected' = after
          /\ changes' = IF after = expected THEN changes ELSE changes + 1
    /\ UNCHANGED <<paused,observed,accepted>>
Pause ==
    /\ ~observed /\ paused' = ~paused
    /\ UNCHANGED <<slots,revision,expected,changes,observed,accepted>>

\* Only membership, the trust generation, and the two cycle amounts are
\* public. Private recovery entries and limits are outside both DTOs.
Read ==
    /\ ~observed /\ observed' = TRUE
    /\ \E caller \in Callers, offered \in {0, 7} :
          accepted' = IF Fault = "Accept" THEN offered ELSE 0
    /\ UNCHANGED <<slots,revision,expected,changes,paused>>
Next == Pause \/ Read \/ (\E c \in Callers, l \in Choices, a \in BOOLEAN : Set(c,l,a))
        \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
Visible == IF Fault = "Sentinel" THEN {slots[i] : i \in Index} ELSE Active
SafeTrustView ==
    /\ Active = expected /\ revision = changes /\ accepted = 0
    /\ Cardinality(Active) = Cardinality(Index \ Vacant)
    /\ (observed => Visible = expected /\ Visible \subseteq Ledgers)
NeverEmpty == ~(observed /\ revision = 0 /\ Visible = {})
NeverFull == ~(observed /\ Cardinality(Visible) = 2)
NeverRevoke == ~(observed /\ revision = 2 /\ Visible = {})
NeverReuse == ~(observed /\ revision = 4 /\ Visible = {"A","C"})
NeverPaused == ~(observed /\ paused /\ Visible # {})
==============================================================================
