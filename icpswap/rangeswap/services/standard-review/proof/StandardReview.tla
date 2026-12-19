------------------------------ MODULE StandardReview ------------------------------
EXTENDS Naturals, ICRules
CONSTANT Bug
VARIABLES supports, grant, prior, route, phase, drift, hint, approved, sends, consent, old
vars == <<supports, grant, prior, route, phase, drift, hint, approved, sends, consent, old>>
\* A settled credit and an unrelated, signed payout keep their interpretation.
Original == <<98, "staged", 2, "reserved">>
Init ==
    /\ supports \in BOOLEAN
    /\ grant \in {"Enough","Short","ExpiresEarly"}
    /\ prior \in {"Clear","Pending","WrongPool"}
    /\ route = "None" /\ phase = "Review" /\ drift = "None" /\ hint = "None"
    /\ approved = FALSE /\ sends = 0 /\ consent = FALSE /\ old = Original
Inspect ==
    /\ phase = "Review"
    /\ phase' = IF prior = "Clear" \/ Bug = "IgnorePrior" THEN "Select" ELSE "Blocked"
    /\ hint' = IF supports \/ Bug = "AssumeSupport" THEN "Pull" ELSE "Stage"
    /\ old' = IF Bug = "Rewrite" THEN <<98,"pull",2,"reserved">> ELSE old
    /\ UNCHANGED <<supports,grant,prior,route,drift,approved,sends,consent>>
Choose ==
    /\ phase = "Select"
    /\ route' \in {"Stage",hint}
    /\ phase' = IF route' = "Stage" \/ (grant # "Enough" /\ Bug # "SkipGrant")
                 THEN "Wallet" ELSE "Submit"
    /\ UNCHANGED <<supports,grant,prior,drift,hint,approved,sends,consent,old>>
Authorize ==
    /\ phase \in {"Wallet","Submit"}
    /\ consent' \in BOOLEAN
    /\ drift' \in {"None","Pair","Fee","Signer","Expired","Grant","Standard"}
    /\ phase' = IF (consent' \/ Bug = "Implicit") /\ (drift' = "None" \/ Bug = "Stale")
                 THEN IF phase = "Wallet" THEN "Funding" ELSE "Dispatch"
                 ELSE "Blocked"
    /\ UNCHANGED <<supports,grant,prior,route,hint,approved,sends,old>>
Wallet ==
    /\ phase = "Funding"
    /\ phase' \in {"Submit","WalletUnknown","Refused"}
    /\ approved' = (phase' = "Submit" /\ route = "Pull")
    /\ UNCHANGED <<supports,grant,prior,route,drift,hint,sends,consent,old>>
Send ==
    /\ phase = "Dispatch"
    /\ sends' = sends + 1
    /\ phase' \in {"Recorded","Unknown","Refused"}
    /\ UNCHANGED <<supports,grant,prior,route,drift,hint,approved,consent,old>>
Recover ==
    /\ phase \in {"Unknown","WalletUnknown"}
    /\ phase' = IF Bug = "Retry" /\ phase = "Unknown" THEN "Dispatch" ELSE "InspectOnly"
    /\ UNCHANGED <<supports,grant,prior,route,drift,hint,approved,sends,consent,old>>
Next == Inspect \/ Choose \/ Authorize \/ Wallet \/ Send \/ Recover \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
SafeFunding ==
    /\ old = Original
    /\ sends <= 1
    /\ (route # "None" => prior = "Clear")
    /\ (route = "Pull" => supports)
    /\ (phase \in {"Funding","Dispatch"} => consent /\ drift = "None")
    /\ (phase = "Dispatch" /\ route = "Pull" => approved \/ grant = "Enough")
NeverFallback == ~(phase = "Recorded" /\ route = "Stage" /\ ~supports)
NeverChoice == ~(phase = "Recorded" /\ route = "Stage" /\ supports)
NeverGrant == ~(phase = "Recorded" /\ route = "Pull" /\ grant = "Enough" /\ ~approved)
NeverApproval == ~(phase = "Recorded" /\ route = "Pull" /\ grant = "ExpiresEarly" /\ approved)
NeverStale == ~(phase = "Blocked" /\ drift = "Fee")
NeverPending == ~(phase = "Blocked" /\ prior = "Pending")
NeverWalletLoss == ~(phase = "InspectOnly" /\ sends = 0)
NeverSubmitLoss == ~(phase = "InspectOnly" /\ sends = 1)
NeverRefusal == ~(phase = "Refused" /\ sends = 1)
=============================================================================
