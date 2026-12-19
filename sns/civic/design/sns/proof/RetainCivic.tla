--------------------------- MODULE RetainCivic ---------------------------
EXTENDS Integers
IC == INSTANCE ICRules
CONSTANT Fault
VARIABLES version, stage, transfer, amount, paid, vote, held, awards, audit, enrolled
vars == <<version, stage, transfer, amount, paid, vote, held, awards, audit, enrolled>>
Init ==
    /\ version \in {"Older","Journey"}
    /\ stage = "Live"
    /\ transfer \in {"Blocked","Idle"}
    /\ amount = 30 /\ paid = 0 /\ vote \in {"Open","Adopted"}
    /\ held = IF vote = "Open" THEN 3 ELSE 1
    /\ awards = 0 /\ audit = 17 /\ enrolled = "Fixed"
Pause ==
    /\ stage = "Live" /\ stage' = "Paused"
    /\ UNCHANGED <<version,transfer,amount,paid,vote,held,awards,audit,enrolled>>
Upgrade ==
    /\ stage = "Paused"
    /\ \E fits \in BOOLEAN :
        LET accept == version = "Journey" /\ (transfer = "Idle" \/ Fault = "SkipDrain")
            ok == accept /\ fits
        IN /\ version' = IC!Commit(version,"Next",accept,fits)
           /\ stage' = IF ok THEN "Restored" ELSE "Rollback"
           /\ held' = IF ok /\ Fault = "LoseHold" THEN 0 ELSE held
           /\ awards' = IF ok /\ Fault = "Retro" THEN 1 ELSE awards
           /\ audit' = IF ok /\ Fault = "Reset" THEN 0 ELSE audit
           /\ UNCHANGED <<transfer,amount,paid,vote,enrolled>>
Resume ==
    /\ stage = "Rollback" /\ stage' = "Live"
    /\ UNCHANGED <<version,transfer,amount,paid,vote,held,awards,audit,enrolled>>
Finish ==
    /\ stage = "Live" /\ transfer = "Blocked"
    /\ transfer' = "Idle" /\ amount' = amount-10 /\ paid' = 10 /\ audit' = audit+1
    /\ UNCHANGED <<version,stage,vote,held,awards,enrolled>>
SettleVote ==
    /\ stage \in {"Live","Restored"} /\ vote # "Done"
    /\ vote' = IF vote = "Open" THEN "Adopted" ELSE "Done"
    /\ held' = IF vote = "Open" THEN 1 ELSE 0
    /\ audit' = audit + 1
    /\ UNCHANGED <<version,stage,transfer,amount,paid,awards,enrolled>>
Enable ==
    /\ stage = "Restored" /\ enrolled="Fixed"
    /\ enrolled' = IF Fault="EnableLegacy" THEN "Enabled" ELSE "Declined"
    /\ UNCHANGED <<version,stage,transfer,amount,paid,vote,held,awards,audit>>
Next == Pause \/ Upgrade \/ Resume \/ Finish \/ SettleVote \/ Enable \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
RetainSafe ==
    /\ (version="Next") = (stage="Restored")
    /\ (stage="Restored" => transfer="Idle")
    /\ amount + paid = 30 /\ audit >= 17 /\ awards=0 /\ enrolled # "Enabled"
    /\ held = CASE vote="Open" -> 3 [] vote="Adopted" -> 1 [] OTHER -> 0
NeverKeep == ~(stage="Restored" /\ vote="Open" /\ paid=10)
NeverOld == ~(version="Older" /\ stage="Rollback")
NeverBusy == ~(transfer="Blocked" /\ stage="Rollback" /\ version="Journey")
NeverPaid == ~(stage="Restored" /\ vote="Done" /\ paid=10)
NeverDeclined == enrolled # "Declined"
=========================================================================
