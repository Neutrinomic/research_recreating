----------------------------- MODULE Admission -----------------------------
EXTENDS Naturals, ICRules
CONSTANT Fault
VARIABLES fee, valid, phase, rows, accounts, quoted, original, saved
vars == <<fee, valid, phase, rows, accounts, quoted, original, saved>>
Init == /\ fee = 2 /\ valid = FALSE /\ phase = "Idle" /\ rows = 0
        /\ accounts = 0 /\ quoted = 0 /\ original = 0 /\ saved = 0
Check ==
    /\ phase = "Idle"
    /\ valid' \in BOOLEAN /\ quoted' = fee /\ phase' = "Checked"
    /\ UNCHANGED <<fee, rows, accounts, original, saved>>
Refresh ==
    /\ fee = 2 /\ fee' = 3
    /\ saved' = IF Fault = "rewrite" /\ saved > 0 THEN 3 ELSE saved
    /\ UNCHANGED <<valid, phase, rows, accounts, quoted, original>>
Admit ==
    /\ phase = "Checked"
    /\ LET allowed == quoted = fee /\ (valid \/ Fault = "skip")
       IN /\ phase' = IF allowed THEN "Sent" ELSE "Rejected"
          /\ rows' = IF allowed THEN 1 ELSE 0
          /\ accounts' = rows'
          /\ original' = (IF allowed THEN quoted ELSE 0) /\ saved' = original'
    /\ UNCHANGED <<fee,valid,quoted>>
Settle ==
    /\ phase = "Sent" /\ phase' \in {"Done","Refused"}
    /\ accounts' = IF phase' = "Refused" THEN 0 ELSE 1
    /\ UNCHANGED <<fee,valid,rows,quoted,original,saved>>
Next == Check \/ Refresh \/ Admit \/ Settle \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
StableAdmission ==
    /\ (~valid => rows = 0 /\ accounts = 0)
    /\ saved = original
    /\ (phase = "Refused" => accounts = 0 /\ rows = 1)
    /\ (phase = "Sent" => accounts = 1 /\ saved = quoted)
NeverFree == ~(phase = "Refused" /\ accounts = 0)
NeverOld == ~(phase = "Done" /\ saved = 2 /\ fee = 3)
NeverStale == ~(phase = "Rejected" /\ valid /\ quoted # fee)
============================================================================
