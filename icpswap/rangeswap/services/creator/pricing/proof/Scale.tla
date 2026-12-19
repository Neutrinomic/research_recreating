------------------------------ MODULE Scale ------------------------------
EXTENDS Naturals, ICRules
CONSTANT Fault
VARIABLES request, stage, pinned, verdict, didCheck, saved, bad
vars == <<request, stage, pinned, verdict, didCheck, saved, bad>>
Launch == {"fund", "issue", "create"}
Exit == {"return", "withdraw", "reconcile"}
Checks == {"preview","approval","journal"}
Samples == {"match","base","quote","offline"}
Init == /\ request \in Launch \cup Exit /\ stage = "preview"
        /\ pinned = TRUE /\ verdict = "match" /\ didCheck = FALSE
        /\ saved = FALSE /\ bad = FALSE
LoseOwner == /\ pinned /\ pinned' = FALSE /\ stage \in Checks
             /\ UNCHANGED <<request, stage, verdict, didCheck, saved, bad>>
Observe(v) ==
    LET need == request \in Launch
        read == IF need THEN stage # Fault ELSE Fault = "blockExit"
        valid == v = "match" \/ ~read \/ (Fault = "oneSide" /\ v = "quote")
        pass == pinned /\ valid
        finish == stage = "journal"
        send == Dispatched(TRUE, 0, pass, finish)
    IN /\ stage \in Checks /\ verdict' = v
       /\ didCheck' = read
       /\ stage' = CASE ~pass -> "stopped"
                      [] stage = "preview" -> "approval"
                      [] stage = "approval" -> "journal"
                      [] OTHER -> "sent"
       /\ saved' = ((stage' = "journal" \/ send) /\ request # "reconcile")
       /\ bad' = (IF need THEN (pass /\ v # "match") ELSE (pinned /\ ~pass))
       /\ UNCHANGED <<request, pinned>>
Next == LoseOwner \/ (\E v \in Samples : Observe(v)) \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
SafeScale == /\ ~bad
             /\ (stage = "stopped" => ~saved)
             /\ (stage = "sent" => pinned)
             /\ (request \in Exit => ~didCheck)
NeverPrice == ~(request = "create" /\ stage = "sent")
NeverReject == ~(request = "fund" /\ stage = "stopped" /\ pinned /\ verdict = "base")
NeverExitOffline == ~(request = "return" /\ stage = "sent" /\ verdict = "offline")
NeverWithdraw == ~(request = "withdraw" /\ stage = "sent" /\ verdict = "quote")
NeverRecover == ~(request = "reconcile" /\ stage = "sent" /\ ~saved)
NeverInvalidate == ~(request = "issue" /\ stage = "stopped" /\ ~pinned)
=============================================================================
