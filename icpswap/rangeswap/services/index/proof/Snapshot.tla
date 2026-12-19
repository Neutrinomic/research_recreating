--------------------------- MODULE Snapshot ---------------------------
EXTENDS Naturals, Sequences
CONSTANT IgnoreRevision
VARIABLES rev, visible, published, stage, basis, reset, interrupted
vars == <<rev, visible, published, stage, basis, reset, interrupted>>
\* Two positions trade owners simultaneously. A mixed pair belongs to no revision.
Owners(r) == IF r = 1 THEN <<1,2>> ELSE <<2,1>>
Init ==
    /\ rev = 1 /\ visible = <<>> /\ published = 0 /\ stage = <<>>
    /\ basis = 0 /\ reset = FALSE /\ interrupted = FALSE
Move ==
    /\ rev = 1 /\ rev' = 2
    /\ UNCHANGED <<visible, published, stage, basis, reset, interrupted>>
First ==
    /\ basis = 0 /\ basis' = rev /\ stage' = <<Owners(rev)[1]>>
    /\ UNCHANGED <<rev, visible, published, reset, interrupted>>
Second ==
    /\ basis # 0 /\ (basis = rev \/ IgnoreRevision)
    /\ visible' = Append(stage, Owners(rev)[2]) /\ published' = rev
    /\ basis' = 0 /\ stage' = <<>>
    /\ UNCHANGED <<rev, reset, interrupted>>
Discard ==
    /\ basis # 0 /\ basis # rev
    /\ basis' = 0 /\ stage' = <<>> /\ reset' = TRUE
    /\ UNCHANGED <<rev, visible, published, interrupted>>
Interrupt ==
    /\ basis # 0 /\ interrupted' = TRUE
    /\ UNCHANGED <<rev, visible, published, stage, basis, reset>>
Next == First \/ Second \/ Move \/ Discard \/ Interrupt
Spec == Init /\ [][Next]_vars
WholeSnapshot ==
    /\ published <= rev
    /\ visible = (IF published = 0 THEN <<>> ELSE Owners(published))
    /\ stage = (IF basis = 0 THEN <<>> ELSE <<Owners(basis)[1]>>)
NeverPublished == published = 0
NeverStale == ~(rev = 2 /\ published = 1)
NeverRestarted == ~(reset /\ published = 2)
NeverResumed == ~(interrupted /\ published = 2)
=====================================================================
