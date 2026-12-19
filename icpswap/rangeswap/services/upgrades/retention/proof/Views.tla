------------------------------ MODULE Views ------------------------------
EXTENDS Naturals
CONSTANT Fault
Views == {"History", "Failures"}
VARIABLES stage, failed, grant, revision, review, snapshot, hidden, audit, unsafe, locked
vars == <<stage,failed,grant,revision,review,snapshot,hidden,audit,unsafe,locked>>
Terminal == stage \in {"Done","Skipped"}
Init ==
    /\ stage = "Active" /\ failed = FALSE /\ grant = TRUE /\ revision = 0
    /\ review = "" /\ snapshot = 0 /\ hidden = {} /\ audit = {}
    /\ unsafe = FALSE /\ locked = TRUE
Attempt ==
    /\ stage = "Active" /\ stage' \in {"Held","Done","Skipped"}
    /\ failed' = (stage' = "Held") /\ locked' = failed'
    /\ UNCHANGED <<grant,revision,review,snapshot,hidden,audit,unsafe>>
Retry ==
    /\ stage = "Held" /\ stage' = "Done" /\ locked' = FALSE
    /\ UNCHANGED <<failed,grant,revision,review,snapshot,hidden,audit,unsafe>>
Review ==
    /\ grant /\ (Terminal \/ Fault = "HideHeld") /\ review = ""
    /\ review' \in Views \ hidden /\ (review' = "Failures" => failed)
    /\ snapshot' = revision
    /\ UNCHANGED <<stage,failed,grant,revision,hidden,audit,unsafe,locked>>
Revoke ==
    /\ grant /\ grant' = FALSE
    /\ UNCHANGED <<stage,failed,revision,review,snapshot,hidden,audit,unsafe,locked>>
AdvanceJournal ==
    /\ revision = 0 /\ revision' = 1
    /\ UNCHANGED <<stage,failed,grant,review,snapshot,hidden,audit,unsafe,locked>>
Clear(view) ==
    /\ review # "" /\ view \in Views \ hidden
    /\ (view = "Failures" => failed)
    /\ (Terminal \/ Fault = "HideHeld")
    /\ (view = review \/ Fault = "SwapSelection")
    /\ (grant \/ Fault = "IgnoreRevocation")
    /\ (snapshot = revision \/ Fault = "IgnoreChange")
    /\ hidden' = hidden \cup {view}
    /\ audit' = IF Fault = "ForgetAudit" THEN audit ELSE audit \cup {view}
    /\ unsafe' = (unsafe \/ ~grant \/ view # review \/ snapshot # revision)
    /\ review' = ""
    /\ UNCHANGED <<stage,failed,grant,revision,snapshot,locked>>
Next == Attempt \/ Retry \/ Review \/ Revoke \/ AdvanceJournal
        \/ (\E view \in Views : Clear(view)) \/ UNCHANGED vars
Spec == Init /\ [][Next]_vars
SafeViews ==
    /\ ~unsafe /\ hidden = audit /\ (locked <=> ~Terminal)
    /\ (locked => hidden = {}) /\ ("Failures" \in hidden => failed)
NeverHistory == ~(stage = "Skipped" /\ hidden = {"History"})
NeverSettled == ~(failed /\ hidden = {"Failures"})
NeverCleared == ~(hidden = Views)
NeverHeld == ~(stage = "Held" /\ locked /\ failed)
NeverRevoked == ~(review # "" /\ ~grant)
NeverStale == ~(review # "" /\ revision # snapshot)
=============================================================================
