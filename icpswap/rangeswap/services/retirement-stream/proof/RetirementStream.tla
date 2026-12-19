---------------------- MODULE RetirementStream -------------------------
EXTENDS Naturals, ICRules
CONSTANT Bug
VARIABLES phase, resumed, flaw, credit, reserved, delivered, seen, exposed, clear
vars == <<phase, resumed, flaw, credit, reserved, delivered, seen, exposed, clear>>
\* A current book sees net funding of 7. Available dust 1, promised gross
\* 4 and pool inventory 2 partition the seven. A pending transfer may have
\* already taken effect. The independent index supplies the matching hold.
Init ==
    /\ phase = "Owner" /\ resumed = FALSE /\ delivered \in BOOLEAN
    /\ flaw \in {"None","Revision","Authority","Token","Truncated","Index","Total"}
    /\ credit = 0 /\ reserved = 0 /\ seen = 0 /\ exposed = FALSE /\ clear = FALSE
Owner ==
    /\ phase = "Owner" /\ phase' = "Row" /\ credit' = 1 /\ seen' = 1
    /\ UNCHANGED <<resumed, flaw, reserved, delivered, exposed, clear>>
Pause ==
    /\ phase = "Row" /\ ~resumed /\ phase' = "Resume"
    /\ UNCHANGED <<resumed, flaw, credit, reserved, delivered, seen, exposed, clear>>
Stable == flaw \notin {"Revision","Authority","Token"}
Resume ==
    /\ phase = "Resume" /\ resumed' = TRUE
    /\ phase' = IF Stable \/ Bug = "SkipResume" THEN "Row" ELSE "Rejected"
    /\ UNCHANGED <<flaw, credit, reserved, delivered, seen, exposed, clear>>
Row ==
    /\ phase = "Row" /\ (resumed \/ Stable)
    /\ phase' = IF flaw = "Truncated" /\ Bug # "SkipTail" THEN "Rejected" ELSE "Index"
    /\ reserved' = IF Bug = "DropHeld" /\ delivered THEN 0 ELSE 4
    /\ credit' = IF Bug = "DustAgain" THEN credit + 1 ELSE credit
    /\ seen' = IF flaw = "Truncated" THEN seen ELSE seen + 1
    /\ UNCHANGED <<resumed, flaw, delivered, exposed, clear>>
Index ==
    /\ phase = "Index"
    /\ phase' = IF (flaw = "Index" /\ Bug # "IgnoreIndex") \/
                     (flaw = "Total" /\ Bug # "IgnoreTotals") THEN "Rejected" ELSE "Report"
    /\ exposed' = (phase' = "Report")
    /\ clear' = (exposed' /\ Bug = "Clear")
    /\ UNCHANGED <<resumed, flaw, credit, reserved, delivered, seen>>
Next == Owner \/ Pause \/ Resume \/ Row \/ Index \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
SafeRetirementStream ==
    /\ ~clear
    /\ (exposed = (phase = "Report"))
    /\ (exposed => (flaw = "None" /\ seen = 2 /\ reserved = 4 /\ credit = 1 /\ 2 + reserved + credit = 7))
NeverResumed == ~(exposed /\ resumed /\ delivered)
NeverSingleRun == ~(exposed /\ ~resumed /\ ~delivered)
NeverDrift == ~(phase = "Rejected" /\ resumed /\ flaw = "Revision")
NeverRevoked == ~(phase = "Rejected" /\ flaw = "Authority")
NeverCut == ~(phase = "Rejected" /\ flaw = "Truncated")
NeverIndex == ~(phase = "Rejected" /\ flaw = "Index")
NeverTotal == ~(phase = "Rejected" /\ flaw = "Total")
=============================================================================
