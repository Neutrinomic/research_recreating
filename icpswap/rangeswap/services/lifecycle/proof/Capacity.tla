------------------------------ MODULE Capacity -----------------------------
EXTENDS Naturals
CONSTANT Bug
VARIABLES role, retired, sample, adjunct, liquid, total, state, detail
vars == <<role, retired, sample, adjunct, liquid, total, state, detail>>
Reserve == 2
Init ==
    /\ role \in {"backup", "refunds"}
    /\ retired \in BOOLEAN
    /\ sample \in {"Live","WrongPool","WrongRole","Missing","Expired","Changed"}
    /\ adjunct \in {"Verified","Missing","Old"}
    /\ liquid \in 0..2
    /\ total = liquid + 2
    /\ state = "Idle" /\ detail = "None"
Eligible == role = "backup" \/ retired
Known == Eligible /\ sample = "Live"
Read ==
    LET permit == Known \/ (Bug = "SkipPin" /\ sample \in {"WrongPool","WrongRole"})
                        \/ (Bug = "UseOld" /\ sample = "Expired")
        usable == IF Bug = "UseTotal" THEN total ELSE liquid
    IN /\ state' = CASE ~permit -> "Unknown"
                     [] usable = 0 -> "Depleted"
                     [] usable < Reserve -> "Shortfall"
                     [] OTHER -> "Met"
       /\ detail' = CASE ~permit -> "None"
                      [] adjunct = "Verified" \/ Bug = "TrustOld" -> "Current"
                      [] OTHER -> "Unavailable"
       /\ UNCHANGED <<role, retired, sample, adjunct, liquid, total>>
Spec == Init /\ [][Read]_vars
SafeCapacity ==
    \/ state = "Idle"
    \/ /\ (state = "Unknown") = ~Known
       /\ (detail = "None") = ~Known
       /\ (detail = "Current") = (Known /\ adjunct = "Verified")
       /\ (state = "Met") = (Known /\ liquid >= Reserve)
       /\ (state = "Shortfall") = (Known /\ liquid > 0 /\ liquid < Reserve)
       /\ (state = "Depleted") = (Known /\ liquid = 0)
NeverDepleted == ~(role = "backup" /\ state = "Depleted" /\ detail = "Unavailable")
NeverRefund == ~(role = "refunds" /\ state = "Met" /\ detail = "Current")
NeverShort == ~(role = "refunds" /\ state = "Shortfall")
NeverExpired == ~(sample = "Expired" /\ state = "Unknown")
NeverActive == ~(role = "refunds" /\ sample = "Live" /\ ~retired /\ state = "Unknown")
============================================================================
