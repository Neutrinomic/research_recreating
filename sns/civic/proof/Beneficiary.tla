--------------------------- MODULE Beneficiary ---------------------------
EXTENDS Naturals, ICRules
CONSTANT Fault
VARIABLES asset, recipient, path, phase, booked, paid, observed
vars == <<asset, recipient, path, phase, booked, paid, observed>>

\* One saved proposal and an immutable destination. The issuer and anonymous
\* principal already fail validation. A retained approval was never a debit.
Protected == {"governance", "root", "swap", "icp", "civ"}
Allowed == recipient \notin Protected
Init ==
    /\ asset \in {"ICP","CIV"}
    /\ recipient \in Protected \cup {"user"}
    /\ path \in {"new","retained","hold","locked"}
    /\ phase = CASE path = "new" -> "submit"
                  [] path = "retained" -> "execute"
                  [] path = "hold" -> "reserve"
                  [] OTHER -> "unknown"
    /\ booked = (path = "locked")
    /\ paid \in IF booked THEN BOOLEAN ELSE {FALSE}
    /\ observed = FALSE

\* A legacy protected approval can expire. An ambiguous transfer remains
\* independently reconcilable without permission to open another transfer.
Guard(p, next, bug) ==
    /\ phase = p
    /\ phase' = IF Allowed \/ Fault = bug THEN next ELSE "refused"
    /\ UNCHANGED <<asset, recipient, path, booked, paid, observed>>
Reserve ==
    /\ phase = "reserve"
    /\ booked' = (Allowed \/ Fault = "Hold")
    /\ phase' = IF booked' THEN "unknown" ELSE "refused"
    /\ UNCHANGED <<asset, recipient, path, paid, observed>>
LedgerCommit ==
    /\ phase = "unknown" /\ ~paid
    /\ paid' = TRUE
    /\ UNCHANGED <<asset, recipient, path, phase, booked, observed>>
Resolve ==
    /\ phase = "unknown"
    /\ \E correct \in BOOLEAN :
          /\ observed' = ((paid /\ correct) \/ Fault = "Unverified")
          /\ phase' = IF observed' THEN "confirmed" ELSE "unknown"
          /\ booked' = (~observed' /\ Fault # "Release")
    /\ UNCHANGED <<asset, recipient, path, paid>>
Next == Guard("submit", "execute", "Admit")
     \/ Guard("execute", "reserve", "Execute")
     \/ Reserve \/ LedgerCommit \/ Resolve \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
BeneficiarySafe ==
    /\ (path = "new" /\ phase = "execute" => Allowed)
    /\ (path = "retained" /\ phase = "reserve" => Allowed)
    /\ (path # "locked" /\ (booked \/ paid) => Allowed)
    /\ (observed => paid)
    /\ (phase = "unknown" => booked)
    /\ (phase = "confirmed" => observed /\ ~booked)
NeverCIV == ~(asset = "CIV" /\ path = "new" /\ observed)
NeverICP == ~(asset = "ICP" /\ path = "new" /\ observed)
NeverSubmitRefused == ~(path = "new" /\ recipient = "root" /\ phase = "refused")
NeverRetainedRefused == ~(path = "retained" /\ recipient = "swap" /\ phase = "refused")
NeverHoldRefused == ~(path = "hold" /\ recipient = "civ" /\ phase = "refused")
NeverRecovered == ~(path = "locked" /\ ~Allowed /\ observed)
NeverApproved == ~(path = "retained" /\ Allowed /\ observed)
=========================================================================
