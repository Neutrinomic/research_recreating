--------------------------- MODULE SettlementHelp ---------------------------
EXTENDS Naturals
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES phase, leg, minute, attempts, stage, receipt, shown, sent, verdict, stale
vars == <<phase, leg, minute, attempts, stage, receipt, shown, sent, verdict, stale>>
\* A one-page review of an existing settlement, in minutes after creation.
\* A successful helper calls only resume_settlement with the existing ID.
Init ==
    /\ phase = "Review" /\ leg \in {"Fund","Register","Collect"}
    /\ minute \in {4,5,1379,1380,1440}
    /\ attempts \in {1,2} /\ stage \in {"Blocked","Pending","Settled"}
    /\ receipt \in BOOLEAN /\ (leg = "Register" => ~receipt)
    /\ shown = "Unknown" /\ sent = 0 /\ verdict = "None" /\ stale = FALSE

\* For a second attempt the last send was at minute five.
Earliest == IF attempts = 1 THEN 5 ELSE 10
Eligible ==
    /\ (stage = "Blocked" \/ Fault = "Pending")
    /\ \/ leg = "Register" \/ receipt
       \/ /\ (minute >= Earliest \/ Fault = "Backoff")
          /\ (minute < 1380 \/ Fault = "Expiry")
Report ==
    /\ phase = "Review" /\ phase' = "Confirm"
    /\ shown' = IF Eligible THEN "Continue" ELSE "Inspect"
    /\ UNCHANGED <<leg,minute,attempts,stage,receipt,sent,verdict,stale>>
Race ==
    /\ phase = "Confirm" /\ ~stale /\ stale' = TRUE
    /\ UNCHANGED <<leg,minute,attempts,stage,receipt,sent,verdict,shown,phase>>
Confirm ==
    LET allowed == shown = "Continue" /\ (~stale \/ Fault = "Stale")
    IN /\ phase = "Confirm" /\ phase' = "Done"
       /\ sent' = IF allowed THEN 1 ELSE 0
       /\ verdict' = CASE ~allowed -> "Skip"
                          [] Fault = "Fresh" -> "NewTransfer"
                          [] leg = "Register" -> "Register"
                          [] receipt -> "UseReceipt"
                          [] OTHER -> "SameDebit"
       /\ UNCHANGED <<leg,minute,attempts,stage,receipt,shown,stale>>
Next == Report \/ Race \/ Confirm \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
RescueSafe ==
    /\ (sent = 1 => stage = "Blocked" /\ ~stale /\ phase = "Done")
    /\ verdict # "NewTransfer"
    /\ (verdict = "SameDebit" => minute >= Earliest /\ minute < 1380 /\ ~receipt)
    /\ (verdict = "UseReceipt" => receipt)
    /\ (verdict = "Register" => leg = "Register")
NeverFund == ~(leg = "Fund" /\ minute = 5 /\ verdict = "SameDebit")
NeverCollect == ~(leg = "Collect" /\ minute = 1379 /\ verdict = "SameDebit")
NeverEarly == ~(minute = 5 /\ attempts = 2 /\ stage = "Blocked" /\ ~stale /\ verdict = "Skip")
NeverLate == ~(minute = 1380 /\ stage = "Blocked" /\ ~stale /\ verdict = "Skip")
NeverReceipt == ~(minute = 1440 /\ verdict = "UseReceipt")
NeverRegister == ~(minute = 1440 /\ verdict = "Register")
NeverStale == ~(shown = "Continue" /\ stale /\ verdict = "Skip")
=============================================================================
