---------------------------- MODULE ExitRecovery ----------------------------
EXTENDS Naturals, ICRules
CONSTANT AssumeRefused, AutoConsent, TrustHint
VARIABLES exit, released, approved, fresh, sent, stage, transfer, verified
vars == <<exit, released, approved, fresh, sent, stage, transfer, verified>>
Init ==
    /\ exit \in {"BadFee", "Unknown"}
    /\ released = FALSE /\ approved = FALSE /\ fresh = FALSE /\ sent = FALSE
    /\ stage = "Late" /\ transfer = 0 /\ verified = FALSE
Confirm ==
    /\ exit = "BadFee" /\ ~approved /\ approved' = TRUE
    /\ UNCHANGED <<exit, released, fresh, sent, stage, transfer, verified>>
Restore ==
    /\ ~released /\ ((exit = "BadFee" /\ approved) \/ AssumeRefused)
    /\ released' = TRUE
    /\ UNCHANGED <<exit, approved, fresh, sent, stage, transfer, verified>>
Refresh ==
    /\ released /\ ~fresh /\ fresh' = TRUE
    /\ UNCHANGED <<exit, released, approved, sent, stage, transfer, verified>>
SignAgain ==
    /\ fresh /\ exit = "BadFee" /\ exit' = "Signed"
    /\ UNCHANGED <<released, approved, fresh, sent, stage, transfer, verified>>
Send ==
    /\ fresh /\ ~sent /\ (exit = "Signed" \/ AutoConsent) /\ sent' = TRUE
    /\ UNCHANGED <<exit, released, approved, fresh, stage, transfer, verified>>
\* Pair staging is a separate owner subaccount, with its own request.
StageIntent ==
    /\ stage = "Late" /\ stage' = "Intent"
    /\ UNCHANGED <<exit, released, approved, fresh, sent, transfer, verified>>
StageReply ==
    /\ stage = "Intent" /\ stage' \in {"Unknown", "Refused"}
    /\ transfer' = IF stage' = "Unknown" THEN 1 ELSE 0
    /\ UNCHANGED <<exit, released, approved, fresh, sent, verified>>
Inspect(b) ==
    /\ stage = "Unknown" /\ (b = "Exact" \/ TrustHint)
    /\ stage' = "Paid" /\ verified' = (b = "Exact")
    /\ UNCHANGED <<exit, released, approved, fresh, sent, transfer>>
Next == Confirm \/ Restore \/ Refresh \/ SignAgain \/ Send \/ StageIntent \/ StageReply
        \/ Inspect("Exact") \/ Inspect("Foreign") \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
SafeExitRecovery ==
    /\ (released => approved /\ exit # "Unknown")
    /\ (sent => released /\ fresh /\ exit = "Signed")
    /\ (stage = "Paid" => verified /\ transfer = 1)
    /\ (stage = "Refused" => transfer = 0)
NeverRestored == ~(released /\ ~fresh /\ ~sent)
NeverRepriced == ~(fresh /\ ~sent /\ exit = "BadFee")
NeverNewExit == ~sent
NeverIndependent == ~(exit = "Unknown" /\ stage = "Paid")
NeverHeld == ~(stage = "Unknown" /\ released)
NeverStageRefused == ~(stage = "Refused")
=============================================================================
