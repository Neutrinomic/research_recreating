----------------------- MODULE RetirementReview -------------------------
EXTENDS Naturals, ICRules
CONSTANT Bug
VARIABLES caller, membership, sample, changed, stage, verified, complete, clear
vars == <<caller, membership, sample, changed, stage, verified, complete, clear>>
\* Two original creations. The first is retired. The second can invalidate
\* the batch. The review observes a change at the final fence, if any.
Init ==
    /\ caller \in {"Governance", "Other"}
    /\ membership \in {"Retired", "Active", "Replaced", "PartialBatch"}
    /\ sample \in {"Empty", "Holds", "NoBackup", "Truncated", "Shortfall", "Unpinned"}
    /\ changed = "None"
    /\ stage = "Start" /\ verified = FALSE /\ complete = FALSE /\ clear = FALSE
Member == caller = "Governance" /\ membership = "Retired"
Good == Member /\ changed = "None" /\ sample \in {"Empty", "Holds", "Shortfall"}
Preflight ==
    /\ stage = "Start"
    /\ stage' = IF (caller = "Governance" \/ Bug = "SkipCaller") /\
                   (membership = "Retired" \/ Bug = "FirstOnly")
                THEN "Read" ELSE "Denied"
    /\ UNCHANGED <<caller, membership, sample, changed, verified, complete, clear>>
Observe ==
    /\ stage = "Read"
    /\ stage' = "Recheck"
    /\ changed' \in {"None", "Authority", "EarlierPool", "RegistryVersion"}
    /\ UNCHANGED <<caller, membership, sample, verified, complete, clear>>
Finish ==
    LET stable == changed = "None" \/ Bug = "Stale"
    IN /\ stage = "Recheck"
       /\ stage' = "Report"
       /\ verified' = stable
       /\ complete' = (stable /\ (sample \in {"Empty", "Holds", "Shortfall"} \/ Bug = "BlindSpot"))
       \* Neither a complete diagnostic nor an empty pool grants clearance.
       /\ clear' = (complete' /\ sample = "Empty" /\ Bug = "EmptyClears")
       /\ UNCHANGED <<caller, membership, sample, changed>>
Next == Preflight \/ Observe \/ Finish \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
SafeRetirementReview ==
    /\ (stage \in {"Read","Recheck","Report"} => Member)
    /\ (stage = "Denied" => ~Member)
    /\ (verified = (stage = "Report" /\ Member /\ changed = "None"))
    /\ (complete = (stage = "Report" /\ Good))
    /\ ~clear
NeverEmpty == ~(complete /\ sample = "Empty")
NeverHolds == ~(complete /\ sample = "Holds")
NeverShort == ~(complete /\ sample = "Shortfall")
NeverMissing == ~(verified /\ ~complete /\ sample = "NoBackup")
NeverTruncated == ~(verified /\ ~complete /\ sample = "Truncated")
NeverChanged == ~(stage = "Report" /\ changed = "EarlierPool" /\ ~verified)
NeverReplaced == ~(stage = "Denied" /\ caller = "Governance" /\ membership = "Replaced")
NeverUnauthorized == ~(stage = "Denied" /\ membership = "Retired" /\ caller = "Other")
=========================================================================
